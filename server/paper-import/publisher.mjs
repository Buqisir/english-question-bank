import { nextPublicationOrdinal, parseCanonicalVersionOrdinal, publicationDiskOrdinals } from './assetPaths.mjs'
import { assertNoOwnershipJournal, importOwnershipJournal, withPublicationJournalLock } from '../paper-canonical/groupOwnershipAssets.mjs'
import { beginOwnershipWrite, captureOwnershipSelectorChange, refreshPublishedOwnership, verifyPublishedOwnership } from '../paper-canonical/groupOwnership.mjs'
import { acquireReviewCompatibilityLeader, assertRollbackReservation, assertUnreservedRollbackRecovery, writeRollbackWitness } from '../import-review/reviewCompatibilityScheduling.mjs'
import { withSealedReviewSnapshot } from '../import-review/sealedReviewFiles.mjs'
import { readReviewFileSync } from '../import-review/reviewFileAtRest.mjs'
import { restoreSealedReviewPublication } from '../import-review/sealedPublication.mjs'
import { assertPreparedReviewContent } from '../import-review/preparedReviewContent.mjs'
import { buildProductPreviewPayload } from '../import-review/reviewSubject.mjs'
import { reviewProjectionForTrustedBaseline } from '../import-review/reviewComparisonProjection.mjs'
import { reviewContentDifferences } from '../import-review/reviewCompatibility.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { LISTENING_AUDIO_PATHS } from './listeningAudioEvidence.mjs'
import { reviewedPlaybackSegments } from './listeningReview.mjs'
import { PUBLISHED_LISTENING_PLAYBACK_UI_FILE } from '../../shared/paper-canonical/listeningPlayback.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { isGroupSummaryPlaceholder } from '../../shared/groupSummaryPlaceholder.mjs'
import {
  assertPaperImportAnalysisSidecars,
  assertPaperImportParagraphSummaries,
  assertPaperImportPublicSearchMetadata,
  assertPaperImportPaginationPlan,
  assertPaperImportSourceReferences,
  beginPaperImportPublish,
  captureUnregisteredImportLatest,
  commitPaperImportLatestSwap,
  isRollbackBackupName,
  publicPromotionLatest,
  proveRollbackTree,
  recoverPaperImportLatestSwap,
  recoverPaperImportVersionOnly,
  observeLatestSwapJournal,
  swapPaperImportLatest,
  writePaperImportVersion,
} from './storage.mjs'
import {
  getReadingChoiceGroups,
  makePaperImportIssue,
  makePublicValidationReport,
  validatePaperImportPackage,
} from './validator.mjs'
import { captureDocxSourceMedia } from './docxSourceMedia.mjs'
import { assertPaperAssetsStorage } from './paperStorageMount.mjs'
import {
  admitCanonicalPaperImport,
  admitApprovedSealedCanonicalPublication,
  createFileSystemCanonicalPublicationStore,
  loadCanonicalOnlyConsumers,
  recordCanonicalPublicationCurrent,
  selectCanonicalPublicationCurrent,
} from '../paper-canonical/publication.mjs'
import {
  isTrustedDocxCanonicalImportRequest,
  trustedDocxPublicationSourceAsset,
} from '../paper-canonical/trustedDocxCanonicalRequest.mjs'
import {
  docxPairPublicationSourceAsset,
  isDocxPairCanonicalImportRequest,
} from '../paper-canonical/docxPairCanonicalRequest.mjs'
import {
  isNck1MaterializationCanonicalImportRequest,
  isNck1AnalyzedPackageCanonicalImportRequest,
  nck1MaterializationPublicationSourceAsset,
} from '../paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import {
  buildNck1CompatibilityPackage,
  buildNck1ReviewProjection,
  buildNck1SealedReviewProjection,
  reviewBundleFilePathsForProjection,
  resolveReviewFile,
} from '../import-review/revisionProjection.mjs'
import { validateReviewBundleManifest } from '../import-review/importReviewStore.mjs'
import { SOURCE_REFERENCES_FILE } from './sourceReferences.mjs'
import { readPublishedAnswerCorrections, readSourceReferencePublication } from './sourceReferencePublication.mjs'
import { answerCorrectionPublication, answerCorrectionsByQuestion, effectiveAnswer } from './answerCorrections.mjs'
import { PRODUCT_MANIFEST, readPublishedProducts } from './frozenProducts.mjs'
import { TOPIC_LABEL_TAXONOMY } from '../../shared/topics/topicTaxonomy.mjs'
import {
  loadBoundPaperPaginationPlan,
  paginationSlotBindings,
} from './paginationPlan.mjs'
import {
  canonicalizeVisibleEnglishTypography,
} from '../../shared/paper-canonical/visibleTypography.mjs'
import { markPublicationStep } from '../paper-canonical/publicationSteps.mjs'

const groupTypeMap = {
  reading: 'reading',
  cloze: 'cloze',
  sevenChoices: 'seven_choices',
  grammarFill: 'grammar_cloze',
  // The bank's group_type CHECK has no error-correction value. 'errorCorrection'
  // made every paper with 短文改错 fail at INSERT (2026-12-06 全国乙卷 staff
  // publication). The Canonical Paper keeps the exact type; the bank row is 'other'.
  errorCorrection: 'other',
  listening: 'listening',
  writing: 'writing',
}

export function bankGroupType(groupType) {
  return groupTypeMap[groupType] || 'other'
}

const sourceTypeMap = {
  真题: 'real_exam',
  模拟题: 'mock_exam',
  自编题: 'self_made',
  校本题: 'other',
}

const difficultyMap = {
  低: 'low',
  中: 'medium',
  高: 'high',
}

function stableTail(id) {
  return String(id || '').replace(/^group-/, '').replace(/[^a-zA-Z0-9-]/g, '-')
}

// Listening question IDs are `question:listening:N` in every paper, but
// questions.id is a bank-wide key, so only those rows are scoped by paper.
// Other canonical IDs already carry the paperId or are legacy row IDs.
export function bankQuestionId(paperId, questionId) {
  const id = String(questionId)
  if (!id.startsWith('question:listening:')) return id
  return `question:${paperId}:${id.slice('question:'.length)}`
}

function bankQuestionIdAlias(paperAsset) {
  const sourceByRowId = new Map()
  for (const group of Object.values(paperAsset.content.groups)) {
    for (const questionId of group.questionIds || []) {
      const question = paperAsset.content.questions[questionId]
      if (!question) continue
      const rowId = bankQuestionId(paperAsset.paper.paperId, question.questionId)
      const previous = sourceByRowId.get(rowId)
      if (previous !== undefined && previous !== question.questionId) {
        return {
          code: 'PAPER_IMPORT_BANK_QUESTION_ID_ALIAS',
          message: `Question IDs ${previous} and ${question.questionId} map to the same bank row ${rowId}`,
        }
      }
      sourceByRowId.set(rowId, question.questionId)
    }
  }
  return null
}

function assertUniqueBankQuestionIds(paperAsset) {
  const alias = bankQuestionIdAlias(paperAsset)
  if (alias) throw Object.assign(new Error(alias.message), { code: alias.code })
}

function findSectionTitleForGroup(asset, groupId) {
  for (const part of asset.layoutTree?.parts || []) {
    for (const section of part.sections || []) {
      if ((section.groups || []).some((group) => group.groupId === groupId)) {
        return `${part.title} / ${section.title}`
      }
    }
  }
  return ''
}

function getGroupMaterialText(group) {
  if (group.passage?.paragraphs?.length) {
    return group.passage.paragraphs.map((paragraph) => paragraph.text).join('\n\n')
  }
  if (group.clozeText) return group.clozeText
  if (group.grammarText) return group.grammarText
  return ''
}

function getQuestionType(groupType) {
  if (groupType === 'reading') return '阅读理解'
  if (groupType === 'cloze') return '完形填空'
  if (groupType === 'sevenChoices') return '七选五'
  if (groupType === 'grammarFill') return '语法填空'
  if (groupType === 'errorCorrection') return '短文改错'
  if (groupType === 'listening') return '听力'
  if (groupType === 'writing') return '写作'
  return '其他'
}

function getDefaultScore(group, answers) {
  const scores = (group.questionIds || [])
    .map((questionId) => Number(answers?.[questionId]?.score))
    .filter((score) => Number.isFinite(score) && score > 0)
  return scores.length > 0 ? scores[0] : 0
}

// 题组大意 (Owner 2026-12-10): the lecture overview first; a group without one shows the
// metadata gist rather than its own title or family label, which readers drop as a placeholder.
export function groupSummary({ groupMeta, overview, gist, group, paper }) {
  const authored = typeof groupMeta.summary === 'string' ? groupMeta.summary.trim() : ''
  const placeholder = !authored || authored === group.title || authored === groupMeta.displayTitleOverride
    || (Array.isArray(groupMeta.tags) && groupMeta.tags.includes(authored))
  if (authored && !placeholder) return authored
  const gistText = typeof gist === 'string' ? gist.trim() : ''
  // 位置码标题（reading.d 等）不是大意：没有讲评概述也没有 gist 时写空，读者不显示大意行。
  const slotTitle = typeof group.title === 'string' && group.title.trim() !== '' && isGroupSummaryPlaceholder(group.title)
  if (slotTitle && (!authored || isGroupSummaryPlaceholder(authored))) {
    return overview || gistText
  }
  return overview || gistText || authored || group.title || paper.title
}

function analysisOverview(packageData, groupId) {
  for (const analysis of [
    packageData.readingAnalysis,
    packageData.scAnalysis,
    packageData.clozeAnalysis,
    packageData.grammarFillAnalysis,
  ]) {
    const overview = analysis?.groups?.[groupId]?.overview
    if (typeof overview === 'string' && overview.trim()) return overview.trim()
  }
  return ''
}

function upsertQuestionGroupTags(db, groupId, tags) {
  db.prepare("DELETE FROM tag_links WHERE target_type = 'question_group' AND target_id = ?").run(groupId)
  for (const tagName of tags.filter(Boolean)) {
    const existing = db.prepare('SELECT id FROM tags WHERE name = ?').get(tagName)
    const tagId = existing?.id || `tag-${randomUUID()}`
    if (existing?.id) {
      db.prepare("UPDATE tags SET is_active = 1, updated_at = datetime('now') WHERE id = ?").run(tagId)
    } else {
      db.prepare(
        `
        INSERT INTO tags (id, name, category, description, is_active, updated_at)
        VALUES (?, ?, '导入标签', '', 1, datetime('now'))
        `,
      ).run(tagId, tagName)
    }
    db.prepare(
      `
      INSERT OR IGNORE INTO tag_links (id, tag_id, target_type, target_id)
      VALUES (?, ?, 'question_group', ?)
      `,
    ).run(`tl-${randomUUID()}`, tagId, groupId)
  }
}

const topicTaxonomyByLabel = new Map(TOPIC_LABEL_TAXONOMY.map((entry) => [entry.label, entry]))

function replacePublishedTopicLabels(db, groupId, labels) {
  db.prepare('DELETE FROM question_group_topic_labels WHERE question_group_id = ?').run(groupId)
  const insert = db.prepare(`
    INSERT INTO question_group_topic_labels (
      id, question_group_id, label, theme, theme_group, subtopic,
      source, reason, confidence, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'public-search-metadata-v1', '', 1, datetime('now'), datetime('now'))
  `)
  for (const label of labels) {
    const topic = topicTaxonomyByLabel.get(label)
    if (!topic) throw new Error(`Public search metadata contains unknown topic label: ${label}`)
    insert.run(`qgtl-${randomUUID()}`, groupId, topic.label, topic.theme, topic.themeGroup, topic.subtopic)
  }
}

function publicationRefByName(db, paperId, versionName) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'canonical_paper_publications'").get()) return null
  return db.prepare(`SELECT paper_id AS paperId, version_name AS versionName,
    source_asset_version AS sourceAssetVersion, publication_digest AS publicationDigest
    FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?`).get(paperId, versionName) ?? null
}

function ordinaryVersionRegistration(db, paperId, versionName, assetVersion) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'paper_asset_versions'").get()) return null
  const named = db.prepare(`SELECT asset_version, version_name, status FROM paper_asset_versions
    WHERE paper_id = ? AND version_name = ?`).all(paperId, versionName)
  const otherName = db.prepare(`SELECT 1 FROM paper_asset_versions
    WHERE paper_id = ? AND asset_version = ? AND version_name <> ?`).get(paperId, assetVersion, versionName)
  if (named.length > 1 || otherName || (named.length && named[0].asset_version !== assetVersion)) {
    throw new Error(`Ambiguous ordinary asset registration for ${paperId} ${versionName}`)
  }
  return named[0] ?? null
}

function getPublishedDbAssetVersions(db, paperId) {
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'paper_asset_versions'",
  ).get()
  if (!table) return []
  return db.prepare(
    `
    SELECT asset_version
    FROM paper_asset_versions
    WHERE paper_id = ? AND status = 'published'
    ORDER BY asset_version
    `,
  ).all(paperId).map(({ asset_version: version }) => Number(version))
}

export function getCurrentCanonicalPublication(db, paperId) {
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'canonical_paper_publications'",
  ).get()
  if (!table) return null
  const rows = db.prepare(
    `
    SELECT *
    FROM canonical_paper_publications
    WHERE paper_id = ? AND is_current = 1
    `,
  ).all(paperId)
  if (rows.length > 1) throw new Error(`Ambiguous current publication for ${paperId}`)
  const row = rows[0]
  if (!row) return null
  return {
    paperId: row.paper_id,
    versionName: row.version_name,
    sourceAssetVersion: Number(row.source_asset_version),
    publicationDigest: row.publication_digest,
    visibility: Object.hasOwn(row, 'visibility') ? row.visibility : 'public',
  }
}

function hasImportRegistrations(db, paperId) {
  const hasTable = name => db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name)
  return Boolean((hasTable('canonical_paper_publications')
    && db.prepare('SELECT 1 FROM canonical_paper_publications WHERE paper_id = ? LIMIT 1').get(paperId))
    || (hasTable('paper_asset_versions')
      && db.prepare("SELECT 1 FROM paper_asset_versions WHERE paper_id = ? AND status = 'published' LIMIT 1").get(paperId)))
}

function importPreviousBinding(db, paperId, current, committedTarget) {
  if (!committedTarget && current) {
    const { visibility, ...ref } = current
    return ref
  }
  const canonical = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'canonical_paper_publications'").get()
  const candidates = committedTarget && canonical
    ? db.prepare(`SELECT paper_id AS paperId, version_name AS versionName, source_asset_version AS sourceAssetVersion,
        publication_digest AS publicationDigest FROM canonical_paper_publications
        WHERE paper_id = ? AND version_name <> ? LIMIT 2`).all(paperId, committedTarget)
    : []
  if (candidates.length > 1) return undefined
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'paper_asset_versions'").get()) {
    const rows = db.prepare(`SELECT asset_version AS sourceAssetVersion, source_file_sha256 AS sourceHash
      FROM paper_asset_versions AS assets WHERE paper_id = ? AND status = 'published'
      ${canonical ? `AND NOT EXISTS (SELECT 1 FROM canonical_paper_publications AS canonical
        WHERE canonical.paper_id = assets.paper_id
        ${committedTarget ? 'AND canonical.version_name = assets.version_name AND canonical.source_asset_version = assets.asset_version' : ''})` : ''}
      ${committedTarget ? 'AND asset_version <> ?' : ''}
      ORDER BY asset_version DESC LIMIT ${committedTarget ? 2 : 1}`)
      .all(paperId, ...(committedTarget ? [Number(committedTarget.slice(1))] : []))
    for (const row of rows) candidates.push({ paperId, versionName: `v${row.sourceAssetVersion}`, legacy: true, ...row })
  }
  return candidates.length === 1 ? candidates[0] : undefined
}

function importHistoricalBinding(db, paperId, targetVersion, recorded) {
  if (recorded.versionName === targetVersion) return undefined
  if (recorded.legacy) {
    const row = db.prepare(`SELECT source_file_sha256 AS sourceHash FROM paper_asset_versions
      WHERE paper_id = ? AND asset_version = ? AND status = 'published'`).get(paperId, recorded.sourceAssetVersion)
    return row?.sourceHash === recorded.sourceHash ? recorded : undefined
  }
  const row = db.prepare(`SELECT source_asset_version AS sourceAssetVersion, publication_digest AS publicationDigest
    FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?`).get(paperId, recorded.versionName)
  return row?.sourceAssetVersion === recorded.sourceAssetVersion
    && row.publicationDigest === recorded.publicationDigest ? recorded : undefined
}

// A soft publication the Owner took offline: recorded rows, none current, every one staff-only.
// It may be soft-published again; a legacy paper without recorded rows still may not.
function takenOffline(db, paperId) {
  const rows = db.prepare(`SELECT visibility, is_current FROM canonical_paper_publications WHERE paper_id = ?`).all(paperId)
  return rows.length > 0 && rows.every(row => row.visibility === 'staff' && Number(row.is_current) === 0)
}

export function assertPaperImportVisibility(db, paperId, targetVisibility) {
  const current = getCurrentCanonicalPublication(db, paperId)
  const conflict = targetVisibility === 'staff'
    ? current ? current.visibility !== 'staff' : getPublishedDbAssetVersions(db, paperId).length > 0 && !takenOffline(db, paperId)
    : current?.visibility === 'staff'
  if (conflict) throw Object.assign(new Error(targetVisibility === 'staff'
    ? '已有公开版本，修订请留在审卷预览。'
    : '当前为仅管理可见版本，需要同版晋级。'), {
    code: 'IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT', status: 409, publicationNotWritten: true,
  })
  return current
}

export function exactPublicPromotionCurrent(db, paperId, expected) {
  const current = getCurrentCanonicalPublication(db, paperId)
  if (current?.versionName !== expected.versionName || current.sourceAssetVersion !== expected.assetVersion
    || current.publicationDigest !== expected.canonicalPublicationDigest
    || !['staff', 'public'].includes(current.visibility)) {
    throw Object.assign(new Error('Exact staff publication is no longer current'),
      { code: 'IMPORT_REVIEW_PROMOTION_STALE', status: 409 })
  }
  return current
}

export function promoteStaffPaperToPublic({ db, paperAssetsDir, paperId, expected, operationIds, action, verify }) {
  assertPaperAssetsStorage(paperAssetsDir)
  assertNoOwnershipJournal(paperAssetsDir, paperId, importOwnershipJournal)
  const writes = action !== 'inspect'
  if (writes) db.exec('BEGIN IMMEDIATE')
  try {
    if (writes) assertNoOwnershipJournal(paperAssetsDir, paperId, importOwnershipJournal)
    const ownershipBefore = action === 'inspect' ? null : beginOwnershipWrite(db)
    const current = exactPublicPromotionCurrent(db, paperId, expected)
    const { visibility, ...ref } = current
    let observation = observeLatestSwapJournal(paperAssetsDir, paperId)
    const latest = mode => {
      const result = publicPromotionLatest({ paperAssetsDir, ref, identity: expected, operationIds,
        action: mode, reservedObservation: observation })
      if (result) observation = result
    }
    if (action === 'cleanup') {
      if (visibility !== 'public') throw new Error('Public promotion is no longer current')
      verifyPublishedOwnership(db, paperAssetsDir, paperId)
      latest('cleanup')
      return true
    }
    const versionDir = path.join(paperAssetsDir, paperId, 'versions', ref.versionName)
    const assets = db.prepare(`SELECT asset_version, version_name, version_dir, status FROM paper_asset_versions
      WHERE paper_id=? AND (asset_version=? OR version_name=?)`).all(paperId, ref.sourceAssetVersion, ref.versionName)
    if (assets.length !== 1 || assets[0].status !== 'published' || assets[0].asset_version !== ref.sourceAssetVersion
      || assets[0].version_name !== ref.versionName
      || assets[0].version_dir !== path.join('app/public/paper-assets', paperId, 'versions', ref.versionName)) {
      throw new Error('Exact published asset record is required for public promotion')
    }
    const asset = JSON.parse(readFileSync(path.join(versionDir, 'paper-asset.json'), 'utf8'))
    const source = db.prepare(`SELECT sources.id, sources.file_ref FROM question_groups
      JOIN passages ON question_groups.passage_id=passages.id JOIN sources ON passages.source_id=sources.id
      WHERE question_groups.id=?`)
    const groups = Object.values(asset.content.groups)
    const sourceRef = `paper-assets/${paperId}/versions/${ref.versionName}/paper-asset.json`
    if (!groups.length || groups.some(({ groupId }) => {
      const row = source.get(groupId)
      return row?.file_ref !== sourceRef || row.id !== `src-${stableTail(groupId)}`
    })) throw new Error('Published source file references differ from the exact staff asset')
    verify(visibility)
    if (visibility === 'public') {
      latest('committed')
      verifyPublishedOwnership(db, paperAssetsDir, paperId)
      return true
    }
    if (action === 'inspect') {
      latest('inspect_staff')
      verifyPublishedOwnership(db, paperAssetsDir, paperId)
      return false
    }
    if (action === 'recover') {
      latest('restore')
      verifyPublishedOwnership(db, paperAssetsDir, paperId)
    }
    const retirements = captureOwnershipSelectorChange(db, paperAssetsDir, paperId, ownershipBefore)
    latest('swap')
    latest('committed')
    const changed = db.prepare(`UPDATE canonical_paper_publications SET visibility='public'
      WHERE paper_id=? AND version_name=? AND source_asset_version=? AND publication_digest=?
        AND is_current=1 AND visibility='staff'`).run(paperId, ref.versionName, ref.sourceAssetVersion, ref.publicationDigest)
    if (changed.changes !== 1) throw new Error('Public promotion visibility changed during commit')
    refreshPublishedOwnership(db, paperAssetsDir, paperId, ownershipBefore, retirements)
    db.exec('COMMIT')
    return true
  } finally {
    if (writes && db.isTransaction) db.exec('ROLLBACK')
  }
}

// Spec S7 (Owner 2026-12-10): the Owner withdraws a public paper back to staff-only.
// The bank row is the only authority readers consult (createPublicationReader, static
// assets, ownership): a staff row never selects latest, so one transaction flips the
// visibility and the stale latest tree stays unread until the next public promotion
// swaps it. No file is written, so there is nothing to recover after a crash.
export function withdrawPublicPaperToStaff({ db, paperAssetsDir, paperId, expectedVersion }) {
  const refuse = (code, message) => Object.assign(new Error(message), { code, status: 409 })
  assertPaperAssetsStorage(paperAssetsDir)
  assertNoOwnershipJournal(paperAssetsDir, paperId, importOwnershipJournal)
  if (observeLatestSwapJournal(paperAssetsDir, paperId).journal) {
    throw refuse('IMPORT_REVIEW_WITHDRAW_PUBLICATION_ACTIVE', '这张卷上一次发布还在收尾，稍后再撤回。')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    assertNoOwnershipJournal(paperAssetsDir, paperId, importOwnershipJournal)
    if (observeLatestSwapJournal(paperAssetsDir, paperId).journal) {
      throw refuse('IMPORT_REVIEW_WITHDRAW_PUBLICATION_ACTIVE', '这张卷上一次发布还在收尾，稍后再撤回。')
    }
    const ownershipBefore = beginOwnershipWrite(db)
    const current = getCurrentCanonicalPublication(db, paperId)
    if (current?.visibility === 'staff' && current.versionName === expectedVersion) {
      return { status: 'unchanged', versionName: current.versionName, publicationDigest: current.publicationDigest }
    }
    if (current?.visibility !== 'public' || current.versionName !== expectedVersion) {
      throw refuse('IMPORT_REVIEW_WITHDRAW_STALE', `公开版已不是 ${expectedVersion}，刷新后再看。`)
    }
    // Only a first publication: with an earlier public version the Owner rolls back, and a
    // staff current row would hide every teacher binding to the earlier versions too.
    if (db.prepare(`SELECT 1 FROM canonical_paper_publications
      WHERE paper_id = ? AND is_current = 0 AND visibility = 'public' LIMIT 1`).get(paperId)) {
      throw refuse('IMPORT_REVIEW_WITHDRAW_HAS_EARLIER_PUBLIC', '这张卷有更早的公开版，请用回滚。')
    }
    // A staff row reads only its version directory; without it the Owner would lose the paper too.
    const asset = db.prepare(`SELECT version_dir, status FROM paper_asset_versions
      WHERE paper_id = ? AND asset_version = ? AND version_name = ?`).get(paperId, current.sourceAssetVersion, current.versionName)
    if (asset?.status !== 'published'
      || !existsSync(path.join(paperAssetsDir, paperId, 'versions', current.versionName, 'paper-asset.json'))) {
      throw refuse('IMPORT_REVIEW_WITHDRAW_ARCHIVE_MISSING', '这一版没有独立的版本目录，不能撤回，请让 Agent 处理。')
    }
    const retirements = captureOwnershipSelectorChange(db, paperAssetsDir, paperId, ownershipBefore)
    const changed = db.prepare(`UPDATE canonical_paper_publications SET visibility = 'staff'
      WHERE paper_id = ? AND version_name = ? AND source_asset_version = ? AND publication_digest = ?
        AND is_current = 1 AND visibility = 'public'`).run(paperId, current.versionName, current.sourceAssetVersion,
      current.publicationDigest)
    if (changed.changes !== 1) throw refuse('IMPORT_REVIEW_WITHDRAW_STALE', '公开版在撤回时变了，刷新后再看。')
    refreshPublishedOwnership(db, paperAssetsDir, paperId, ownershipBefore, retirements)
    db.exec('COMMIT')
    return { status: 'withdrawn', versionName: current.versionName, publicationDigest: current.publicationDigest }
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
  }
}

// Owner 2026-12-10: a soft-published (staff-only) paper that was never public, such as the same
// paper imported twice, is taken offline. Its current row stops being current; a recorded paper
// without a current row is read as archived by every reader (visibility.mjs), so it vanishes from
// search, browse and similar passages for everyone, the Owner included. Files stay; a later
// soft publication makes it current again. Like the withdrawal, one transaction and no file write.
export function takeStaffPaperOffline({ db, paperAssetsDir, paperId, expectedVersion }) {
  const refuse = (code, message) => Object.assign(new Error(message), { code, status: 409 })
  assertPaperAssetsStorage(paperAssetsDir)
  assertNoOwnershipJournal(paperAssetsDir, paperId, importOwnershipJournal)
  if (observeLatestSwapJournal(paperAssetsDir, paperId).journal) {
    throw refuse('IMPORT_REVIEW_OFFLINE_PUBLICATION_ACTIVE', '这张卷上一次发布还在收尾，稍后再撤下。')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    assertNoOwnershipJournal(paperAssetsDir, paperId, importOwnershipJournal)
    if (observeLatestSwapJournal(paperAssetsDir, paperId).journal) {
      throw refuse('IMPORT_REVIEW_OFFLINE_PUBLICATION_ACTIVE', '这张卷上一次发布还在收尾，稍后再撤下。')
    }
    const ownershipBefore = beginOwnershipWrite(db)
    const current = getCurrentCanonicalPublication(db, paperId)
    const recorded = db.prepare(`SELECT version_name, publication_digest FROM canonical_paper_publications
      WHERE paper_id = ? AND version_name = ? ORDER BY rowid DESC LIMIT 1`).get(paperId, expectedVersion)
    if (!current && recorded) {
      return { status: 'unchanged', versionName: recorded.version_name, publicationDigest: recorded.publication_digest }
    }
    if (current?.visibility !== 'staff' || current.versionName !== expectedVersion) {
      throw refuse('IMPORT_REVIEW_OFFLINE_STALE', `当前软发布版已不是 ${expectedVersion}，刷新后再看。`)
    }
    // Teachers may hold drafts and notebooks on a version that was ever public; those papers roll back or withdraw.
    if (db.prepare(`SELECT 1 FROM canonical_paper_publications WHERE paper_id = ? AND visibility = 'public' LIMIT 1`).get(paperId)) {
      throw refuse('IMPORT_REVIEW_OFFLINE_WAS_PUBLIC', '这张卷公开过，不能撤下，请用回滚或撤回。')
    }
    const retirements = captureOwnershipSelectorChange(db, paperAssetsDir, paperId, ownershipBefore)
    const changed = db.prepare(`UPDATE canonical_paper_publications SET is_current = 0
      WHERE paper_id = ? AND version_name = ? AND source_asset_version = ? AND publication_digest = ?
        AND is_current = 1 AND visibility = 'staff'`).run(paperId, current.versionName, current.sourceAssetVersion,
      current.publicationDigest)
    if (changed.changes !== 1) throw refuse('IMPORT_REVIEW_OFFLINE_STALE', '软发布版在撤下时变了，刷新后再看。')
    refreshPublishedOwnership(db, paperAssetsDir, paperId, ownershipBefore, retirements)
    db.exec('COMMIT')
    return { status: 'offline', versionName: current.versionName, publicationDigest: current.publicationDigest }
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK')
  }
}

function assertRollbackPaginationVersion({ target, consumers, baseDir }) {
  const consumption = Object.values(consumers)[0]
  const slotBindings = paginationSlotBindings(consumption)
  const loaded = loadBoundPaperPaginationPlan(baseDir, {
    paperId: target.paperId,
    sourceAssetVersion: target.sourceAssetVersion,
    sourceDigest: consumption.sourceAssetDigest,
    slotBindings,
    sourceHasListening: slotBindings.filter((entry) =>
      entry.familyContractId === 'listening').length === 2,
  })
  return loaded ? `bound:${loaded.digest ?? 'null'}` : 'legacy'
}

function rollbackRecoveryAmbiguous(cause) {
  return Object.assign(new Error('Rollback recovery evidence is ambiguous', { cause }),
    { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
}

function proveUnreservedRollback({ db, paperAssetsDir, paperId }, observation, lease) {
  const { journal } = observation
  const assertVacant = () => assertUnreservedRollbackRecovery(lease)
  try {
    assertVacant()
    const current = assertPaperImportVisibility(db, paperId, 'public')
    const recorded = db.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?')
    const targetRow = recorded.get(paperId, journal.targetVersion)
    if (!current || !targetRow || (Object.hasOwn(targetRow, 'visibility') && targetRow.visibility !== 'public')) {
      throw rollbackRecoveryAmbiguous()
    }
    const target = { versionName: targetRow.version_name, sourceAssetVersion: targetRow.source_asset_version,
      publicationDigest: targetRow.publication_digest }

    const committed = current.versionName === target.versionName
    const paperDir = path.join(paperAssetsDir, paperId)
    const backupPresent = lstatSync(path.join(paperDir, journal.previousLatest), { throwIfNoEntry: false })
    const latestDir = path.join(paperDir, 'latest')
    const latestEntry = lstatSync(latestDir, { throwIfNoEntry: false })
    const matches = (ref, recorded) => ref?.paperId === paperId && ref.versionName === recorded.versionName
      && ref.sourceAssetVersion === recorded.sourceAssetVersion && ref.publicationDigest === recorded.publicationDigest
    if (committed || (backupPresent && latestEntry)) {
      if (!latestEntry?.isDirectory() || !matches(JSON.parse(readFileSync(
        path.join(latestDir, 'canonical-paper-publication-ref-v1.json'),
      )), target)) throw rollbackRecoveryAmbiguous()
    }
    let previous = current
    if (committed) {
      if (!backupPresent) {
        if (isRollbackBackupName(journal.previousLatest) || journal.rollbackTree) throw rollbackRecoveryAmbiguous()
        previous = target
      } else if (journal.rollbackTree) {
        previous = publicationRefByName(db, paperId, journal.rollbackTree.ref.versionName)
        if (!previous || !matches(journal.rollbackTree.ref, previous)) throw rollbackRecoveryAmbiguous()
      } else {
        const candidates = db.prepare(`SELECT version_name AS versionName, source_asset_version AS sourceAssetVersion,
          publication_digest AS publicationDigest FROM canonical_paper_publications
          WHERE paper_id = ? AND version_name <> ?
            ${Object.hasOwn(targetRow, 'visibility') ? "AND visibility = 'public'" : ''} LIMIT 2`).all(paperId, target.versionName)
        if (candidates.length !== 1) throw rollbackRecoveryAmbiguous()
        previous = candidates[0]
      }
    }
    const proof = proveRollbackTree(paperDir, backupPresent ? journal.previousLatest : 'latest', paperId, {
      backupName: journal.previousLatest, baseline: journal.rollbackTree,
    })
    if (!matches(proof.tree.ref, previous)) throw rollbackRecoveryAmbiguous()
    return location => {
      try {
        assertVacant()
        if (location) proof.assertUnchanged(location)
        observation.assertUnchanged()
      } catch (cause) { throw rollbackRecoveryAmbiguous(cause) }
    }
  } catch (error) {
    throw rollbackRecoveryAmbiguous(error)
  }
}

function retainedRollbackEvidence({
  db, paperAssetsDir, paperId, authority, retainedPath, status, proof, targetVersion, onRetainedEvidence,
}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  const assertRetained = () => {
    try { proof.assertUnchanged(retainedPath) }
    catch (cause) { throw rollbackRecoveryAmbiguous(cause) }
  }
  assertRetained()
  const currentRef = getCurrentCanonicalPublication(db, paperId)
  const targetRef = publicationRefByName(db, paperId, targetVersion)
  if (!targetRef) throw rollbackRecoveryAmbiguous()
  const witness = writeRollbackWitness(authority, {
    relativePath: path.relative(paperDir, retainedPath), outcomeStatus: status, currentRef, targetRef, tree: proof.tree,
  })
  const assertWitness = () => { witness.assertUnchanged(); assertRetained() }
  onRetainedEvidence?.({ witness, assertUnchanged: assertWitness })
  return assertWitness
}

export function recoverInterruptedPaperImportPublish(input) {
  return recoverPaperImportWithJournalLock(input)
}

function recoverPaperImportWithJournalLock(input, { lease, originalObservation, writerTreeProof, cleanupWriterBackupRoot } = {}) {
  const { db, paperAssetsDir, paperId, beforeRecovery, rollbackAuthority, expectedJournalIdentity, onRetainedEvidence } = input
  if (db.isTransaction) throw new Error('Paper import recovery requires a connection without an active transaction')
  const run = (heldLease, initialObservation) => withPublicationJournalLock(
    db, paperAssetsDir, paperId, importOwnershipJournal, () => {
      const expectsRollback = rollbackAuthority || initialObservation?.journal?.operation === 'rollback'
      let observation
      try {
        observation = observeLatestSwapJournal(paperAssetsDir, paperId)
        const expectedIdentity = initialObservation ? initialObservation.identity : expectedJournalIdentity
        if (expectedIdentity !== undefined && observation.identity !== expectedIdentity) {
          throw new Error(`Publication journal changed for ${paperId}`)
        }
      } catch (error) {
        if (expectsRollback) throw rollbackRecoveryAmbiguous(error)
        throw error
      }
      if (observation.journal?.operation !== 'rollback') {
        if (rollbackAuthority && observation.journal) throw rollbackRecoveryAmbiguous()
        return { result: recoverPaperImportUnderWriterLock(input, observation) }
      }
      const observed = observation
      observation = { ...observed, assertUnchanged() {
        try { observed.assertUnchanged() } catch (error) { throw rollbackRecoveryAmbiguous(error) }
      } }
      if (rollbackAuthority) {
        const assertAuthority = () => assertRollbackReservation(rollbackAuthority, db.location('main'), paperAssetsDir,
          paperId, observation.journal.targetVersion)
        assertAuthority()
        const proof = writerTreeProof ?? beforeRecovery?.(observation)
        if (typeof proof?.assertUnchanged !== 'function' || !proof.tree) throw rollbackRecoveryAmbiguous()
        const validate = location => {
          assertAuthority()
          if (location) {
            try { proof.assertUnchanged(location) } catch (cause) { throw rollbackRecoveryAmbiguous(cause) }
          }
          observation.assertUnchanged()
        }
        return { result: recoverPaperImportUnderWriterLock(input, observation, validate, cleanupWriterBackupRoot,
          (retainedPath, committed) => retainedRollbackEvidence({
            db, paperAssetsDir, paperId, authority: rollbackAuthority, retainedPath,
            status: committed ? 'committed' : 'not_committed', proof,
            targetVersion: observation.journal.targetVersion, onRetainedEvidence,
          })),
        }
      }
      if (!heldLease) return { rollback: observation }
      const validate = writerTreeProof ? location => {
        assertUnreservedRollbackRecovery(heldLease)
        if (location) {
          try { writerTreeProof.assertUnchanged(location) } catch (cause) { throw rollbackRecoveryAmbiguous(cause) }
        }
        observation.assertUnchanged()
      } : proveUnreservedRollback(input, observation, heldLease)
      return { result: recoverPaperImportUnderWriterLock(input, observation, validate, cleanupWriterBackupRoot) }
    },
  )
  const first = run(lease, originalObservation)
  if (!first.rollback) return first.result
  const leader = acquireReviewCompatibilityLeader()
  if (!leader) throw rollbackRecoveryAmbiguous()
  try {
    return run(leader.lease, first.rollback).result
  } finally { leader.release() }
}

function recoverPaperImportUnderWriterLock({
  db, paperAssetsDir, paperId, validateCommittedAssets = null, staffTarget = null,
}, observation, validateBeforeMutation, cleanupWriterBackupRoot, beforeRollbackMarkerCleanup) {
  if (staffTarget) {
    return recoverPaperImportVersionOnly({
      paperAssetsDir, paperId, observation, versionName: staffTarget.versionName, publicationDigest: staffTarget.canonicalPublicationDigest,
      inspect(targetVersion) {
        const current = assertPaperImportVisibility(db, paperId, 'staff')
        const asset = ordinaryVersionRegistration(db, paperId, staffTarget.versionName, targetVersion)
        const recorded = publicationRefByName(db, paperId, staffTarget.versionName)
        if (!asset && !recorded) {
          verifyPublishedOwnership(db, paperAssetsDir, paperId)
          return false
        }
        if (asset?.status !== 'published' || recorded?.sourceAssetVersion !== targetVersion
          || recorded.publicationDigest !== staffTarget.canonicalPublicationDigest
          || current?.sourceAssetVersion !== targetVersion || current.versionName !== staffTarget.versionName
          || current.visibility !== 'staff' || current.publicationDigest !== staffTarget.canonicalPublicationDigest) {
          throw new Error(`Unmatched version-only publication in SQLite for ${paperId}`)
        }
        validateCommittedAssets?.(targetVersion)
        verifyPublishedOwnership(db, paperAssetsDir, paperId)
        return true
      },
    })
  }
  const current = assertPaperImportVisibility(db, paperId, 'public')
  if (!observation.journal) {
    observation.assertUnchanged()
    return { recovered: false }
  }
  const { targetVersion, operation } = observation.journal
  const targetNumber = Number(targetVersion.slice(1))
  const targetRef = publicationRefByName(db, paperId, targetVersion)
  const ordinary = operation === 'publish'
  const asset = ordinary ? ordinaryVersionRegistration(db, paperId, targetVersion, targetNumber) : null
  if (!ordinary && !targetRef) throw new Error(`Ambiguous rollback target registration for ${paperId} ${targetVersion}`)
  return recoverPaperImportLatestSwap({
    paperAssetsDir,
    paperId,
    observation,
    validateBeforeMutation,
    cleanupWriterBackupRoot,
    beforeRollbackMarkerCleanup,
    publishedVersions: asset?.status === 'published' ? [targetNumber] : [],
    registeredTarget: Boolean(targetRef || asset),
    targetBinding: ordinary ? null : targetRef,
    currentBinding: current,
    hasRegistrations: () => hasImportRegistrations(db, paperId),
    previousBinding(committed, recorded) {
      if (recorded === null) return null
      if (committed && recorded) return importHistoricalBinding(db, paperId, targetVersion, recorded)
      return importPreviousBinding(db, paperId, current, committed ? targetVersion : null)
    },
    currentCanonicalVersion: current?.versionName ?? null,
    validateRestored() { verifyPublishedOwnership(db, paperAssetsDir, paperId) },
    validateCommitted(targetVersion) {
      if (!current || !targetRef || current.paperId !== targetRef.paperId
        || current.versionName !== targetRef.versionName || current.publicationDigest !== targetRef.publicationDigest
        || current.sourceAssetVersion !== targetRef.sourceAssetVersion
        || (ordinary && current.sourceAssetVersion !== targetVersion)) {
        throw new Error(`Committed canonical Publication is missing for ${paperId} v${targetVersion}`)
      }
      const consumers = loadCanonicalOnlyConsumers({
        ref: current,
        store: createFileSystemCanonicalPublicationStore({
          rootDir: paperAssetsDir,
          db,
        }),
      })
      const sourceReferences = readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(consumers)[0] })
      readPublishedProducts({ db, paperAssetsDir, consumption: Object.values(consumers)[0] })
      assertPaperImportSourceReferences({ baseDir: path.join(paperAssetsDir, paperId, 'latest'),
        packageData: sourceReferences || {} })
      if (ordinary && validateCommittedAssets) validateCommittedAssets(current.sourceAssetVersion)
      verifyPublishedOwnership(db, paperAssetsDir, paperId)
    },
  })
}

function computeNextPublishVersion({ db, paperAssetsDir, paperId }) {
  const occupied = publicationDiskOrdinals(path.join(paperAssetsDir, paperId, 'versions'))
  for (const [table, column] of [
    ['paper_asset_versions', 'asset_version'],
    ['canonical_paper_publications', 'source_asset_version'],
  ]) {
    if (!db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get('table', table)) continue
    const query = db.prepare(`SELECT version_name, ${column} AS ordinal FROM ${table} WHERE paper_id = ?`)
    query.setReadBigInts(true)
    for (const { version_name: name, ordinal } of query.iterate(paperId)) {
      const nameOrdinal = parseCanonicalVersionOrdinal(name)
      if (nameOrdinal !== null) occupied.push(nameOrdinal)
      if (typeof ordinal === 'bigint' && ordinal > 0n) occupied.push(ordinal)
    }
  }
  return nextPublicationOrdinal(occupied)
}

export function ensurePaperImportDatabaseShape(db) {
  const sourceColumns = db.prepare('PRAGMA table_info(sources)').all()
  if (sourceColumns.length) {
    if (!sourceColumns.some(column => column.name === 'month')) {
      db.exec("ALTER TABLE sources ADD COLUMN month INTEGER CHECK (month IS NULL OR (typeof(month) = 'integer' AND month BETWEEN 1 AND 12))")
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_sources_exam_date ON sources(year DESC, month DESC)')
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_asset_versions (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      asset_version INTEGER NOT NULL,
      version_name TEXT NOT NULL,
      version_dir TEXT NOT NULL,
      source_file_sha256 TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'failed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(paper_id, asset_version)
    );

    CREATE TABLE IF NOT EXISTS paper_import_runs (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      asset_version INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('validated', 'published', 'failed')),
      validation_report_json TEXT NOT NULL DEFAULT '{}',
      publish_report_json TEXT NOT NULL DEFAULT '{}',
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_paper_asset_versions_paper
      ON paper_asset_versions(paper_id, asset_version);
    CREATE INDEX IF NOT EXISTS idx_paper_import_runs_paper
      ON paper_import_runs(paper_id, asset_version);
  `)
}

function upsertPaperAssetToDb(db, packageData, version, options = {}) {
  const { paperAsset, answerKey, importMeta } = packageData
  const paper = paperAsset.paper
  const answers = answerKey.answers || {}
  const corrections = answerCorrectionsByQuestion(options.answerCorrections)
  const sourceType = sourceTypeMap[importMeta.paper.sourceType] || 'other'
  const defaultTags = Array.isArray(importMeta.paper.defaultTags) ? importMeta.paper.defaultTags : []
  const publicSearchMetadata = packageData.publicSearchMetadataBytes
    ? JSON.parse(Buffer.from(packageData.publicSearchMetadataBytes).toString('utf8'))
    : null
  const publicMetadataByGroup = new Map(
    (publicSearchMetadata?.groups || []).map((group) => [group.groupId, group]),
  )

  ensurePaperImportDatabaseShape(db)
  assertUniqueBankQuestionIds(paperAsset)

  for (const [index, group] of Object.values(paperAsset.content.groups).entries()) {
    const groupMeta = importMeta.groups?.[group.groupId] || {}
    const tail = stableTail(group.groupId)
    const sourceId = `src-${tail}`
    const passageId = `passage-${tail}`
    const dbGroupType = bankGroupType(group.groupType)
    const difficulty = difficultyMap[groupMeta.difficulty] || 'medium'
    const sectionTitle = findSectionTitleForGroup(paperAsset, group.groupId)
    const materialText = getGroupMaterialText(group)
    const publicMetadata = publicMetadataByGroup.get(group.groupId) || null
    const summary = groupSummary({ groupMeta, overview: analysisOverview(packageData, group.groupId),
      gist: publicMetadata?.gist, group, paper })
    const groupTitle = groupMeta.displayTitleOverride || group.title
    const defaultScore = getDefaultScore(group, answers)

    db.prepare(
      `
      INSERT INTO sources (id, source_type, year, month, region, paper_name, section, file_ref, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        source_type = excluded.source_type,
        year = excluded.year,
        month = excluded.month,
        region = excluded.region,
        paper_name = excluded.paper_name,
        section = excluded.section,
        file_ref = excluded.file_ref,
        note = excluded.note,
        updated_at = datetime('now')
      `,
    ).run(
      sourceId,
      sourceType,
      importMeta.paper.year,
      importMeta.paper.month ?? null,
      importMeta.paper.region,
      importMeta.paper.paperName,
      sectionTitle,
      `paper-assets/${paper.paperId}/${options.targetVisibility === 'staff' ? `versions/v${version}` : 'latest'}/paper-asset.json`,
      `C7 whole-paper import v${version}`,
    )

    db.prepare(
      `
      INSERT INTO passages (id, source_id, title, material_text, summary, theme, discourse_type, word_count, difficulty, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        source_id = excluded.source_id,
        title = excluded.title,
        material_text = excluded.material_text,
        summary = excluded.summary,
        theme = excluded.theme,
        discourse_type = CASE
          WHEN excluded.discourse_type IS NULL THEN passages.discourse_type
          ELSE excluded.discourse_type
        END,
        word_count = excluded.word_count,
        difficulty = excluded.difficulty,
        note = excluded.note,
        updated_at = datetime('now')
      `,
    ).run(
      passageId,
      sourceId,
      groupTitle,
      materialText,
      summary,
      '',
      publicMetadata?.genre || null,
      publicMetadata?.counts?.wordCount ?? materialText.split(/\s+/).filter(Boolean).length,
      difficulty,
      `paperId=${paper.paperId}; groupId=${group.groupId}; assetVersion=${version}`,
    )

    db.prepare(
      `
      INSERT INTO question_groups (id, passage_id, group_type, title, instruction, display_order, default_score, difficulty, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        passage_id = excluded.passage_id,
        group_type = excluded.group_type,
        title = excluded.title,
        instruction = excluded.instruction,
        display_order = excluded.display_order,
        default_score = excluded.default_score,
        difficulty = excluded.difficulty,
        note = excluded.note,
        updated_at = datetime('now')
      `,
    ).run(
      group.groupId,
      passageId,
      dbGroupType,
      groupTitle,
      sectionTitle,
      index + 1,
      defaultScore,
      difficulty,
      `C7 imported from ${paper.paperId} v${version}`,
    )

    db.prepare('DELETE FROM options WHERE question_id IN (SELECT id FROM questions WHERE group_id = ?)').run(group.groupId)
    db.prepare('DELETE FROM questions WHERE group_id = ?').run(group.groupId)

    for (const [questionIndex, questionId] of (group.questionIds || []).entries()) {
      const question = paperAsset.content.questions[questionId]
      if (!question) continue
      const answer = effectiveAnswer(corrections, questionId,
        answers[questionId]?.answer || paperAsset.answerKey?.answers?.[questionId]?.answer || '')
      const score = Number(answers[questionId]?.score || defaultScore || 0)
      const rowId = bankQuestionId(paper.paperId, question.questionId)
      db.prepare(
        `
        INSERT INTO questions (id, group_id, question_no, question_type, stem, answer, explanation, difficulty, score, display_order, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      ).run(
        rowId,
        group.groupId,
        group.groupType === 'errorCorrection' && question.questionNo === null ? '' : String(question.questionNo),
        getQuestionType(group.groupType),
        question.stem || '',
        answer,
        '',
        difficulty,
        score,
        questionIndex + 1,
        `paperId=${paper.paperId}; assetVersion=${version}`,
      )
      for (const [optionIndex, option] of (question.options || []).entries()) {
        db.prepare(
          `
          INSERT INTO options (id, question_id, label, content, display_order)
          VALUES (?, ?, ?, ?, ?)
          `,
        ).run(`${rowId}-${option.label}`, rowId, option.label, option.text || '', optionIndex + 1)
      }
    }

    upsertQuestionGroupTags(db, group.groupId, [
      ...defaultTags,
      ...(Array.isArray(groupMeta.tags) ? groupMeta.tags : []),
    ])
    if (publicMetadata) replacePublishedTopicLabels(db, group.groupId, publicMetadata.topicLabels)
  }

  if (options.recordAssetVersion !== false) {
    db.prepare(
      `
      INSERT INTO paper_asset_versions (id, paper_id, asset_version, version_name, version_dir, source_file_sha256, status)
      VALUES (?, ?, ?, ?, ?, ?, 'published')
      `,
    ).run(
      `pav-${paper.paperId}-v${version}`,
      paper.paperId,
      version,
      `v${version}`,
      path.join('app/public/paper-assets', paper.paperId, 'versions', `v${version}`),
      packageData.sourceDocx?.sha256 || packageData.sourceAssetDigest,
    )
  }
}

function loadPublishedCompatibilityPackage(versionDir) {
  const read = (relativePath, required = false) => {
    const filePath = path.join(versionDir, relativePath)
    if (!existsSync(filePath)) {
      if (required) throw new Error(`Rollback compatibility artifact is missing: ${relativePath}`)
      return null
    }
    return JSON.parse(readFileSync(filePath, 'utf8'))
  }
  return {
    paperAsset: read('paper-asset.json', true),
    answerKey: read('answer-key.json', true),
    importMeta: read('import-meta.json', true),
    readingAnalysis: read('analyses/reading-choice-analysis-v1.json'),
    scAnalysis: read('analyses/seven-choices-analysis-v1.json'),
    clozeAnalysis: read('analyses/cloze-analysis-v1.json'),
    grammarFillAnalysis: read('analyses/grammar-fill-analysis-v1.json'),
    paragraphSummariesBytes: existsSync(path.join(versionDir, 'paragraph-summaries-v1.json'))
      ? readFileSync(path.join(versionDir, 'paragraph-summaries-v1.json'))
      : null,
    publicSearchMetadataBytes: existsSync(path.join(versionDir, 'public-search-metadata-v1.json'))
      ? readFileSync(path.join(versionDir, 'public-search-metadata-v1.json'))
      : null,
  }
}

function canonicalAdmissionFailure(admission) {
  return {
    ok: false,
    status: 'canonical_admission_failed',
    validation: null,
    publish: null,
    canonicalAdmission: {
      disposition: admission.disposition,
      diagnostics: admission.diagnostics,
      artifacts: admission.artifacts,
    },
  }
}

function bytesSha256(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function importedFamily(group, paperAsset) {
  if (group.groupType === 'reading') return 'reading'
  if (group.groupType === 'sevenChoices') return 'seven-choices'
  if (group.groupType === 'cloze') return 'cloze'
  if (group.groupType === 'grammarFill') return 'grammar-fill'
  if (group.groupType === 'errorCorrection') return 'error-correction'
  if (group.groupType === 'listening') return 'listening'
  if (group.groupType !== 'writing') return null
  const task = paperAsset.content.writingTasks?.[group.writingTaskId]
  if (task?.taskType === 'application') return 'application-writing'
  if (task?.taskType === 'continuation') return 'continuation-writing'
  return null
}

function inlineText(inlines) {
  return (inlines || [])
    .filter((inline) => inline?.kind === 'text')
    .map((inline) => inline.text || '')
    .join('')
}

function importedContentSignature(group, paperAsset) {
  const associations = (paperAsset.sources?.docx?.shapeAssociations || [])
    .filter((association) => association.groupId === group.groupId)
  return (group.passage?.paragraphs || []).map((paragraph) => {
    const association = associations.find((candidate) =>
      paragraph.text.includes(candidate.placeholderMarker))
    return association
      ? {
          kind: 'figure',
          figureId: association.figureId,
          caption: canonicalizeVisibleEnglishTypography(
            association.caption || '',
          ),
        }
      : {
          kind: 'paragraph',
          nodeId: paragraph.paragraphId,
          text: canonicalizeVisibleEnglishTypography(paragraph.text),
        }
  })
}

function canonicalContentSignature(group, importedGroup, paperAsset) {
  const questionNumberByBlankId = new Map(
    (importedGroup.blankIds || []).map((blankId, index) => [
      blankId,
      paperAsset.content.questions[importedGroup.questionIds[index]]
        ?.questionNo,
    ]),
  )
  return (group.content?.blocks || []).map((block, blockIndex) => {
    if (block.kind === 'figure') {
      const media = group.media?.find(
        (candidate) => candidate.mediaId === block.mediaId,
      )
      return {
        kind: 'figure',
        figureId: String(media?.mediaId || block.mediaId || '')
          .replace(/^media:/, ''),
        caption: inlineText(block.caption),
      }
    }
    if (block.kind === 'table') {
      return {
        kind: 'table',
        rows: block.rows.map((row) =>
          row.cells.map((cell) => inlineText(cell.inlines))),
      }
    }
    const text = (block.inlines || []).map((inline) => {
      if (inline.kind === 'text') return inline.text || ''
      if (inline.kind !== 'blank_ref') return ''
      const number = questionNumberByBlankId.get(inline.blankId)
      const family = group.contractRef.familyContractId
      const usesWrappedMarker =
        ['cloze', 'grammar-fill'].includes(family)
        || (
          family === 'seven-choices'
          && importedGroup.passage?.paragraphs?.[blockIndex]?.text
            ?.includes(`__${number}__`)
        )
      return usesWrappedMarker
        ? `__${number}__`
        : String(number)
    }).join('')
    return { kind: block.kind, nodeId: block.nodeId, text }
  })
}

function importedOptions(options) {
  return (options || []).map((option) => ({
    label: option.label,
    text: canonicalizeVisibleEnglishTypography(option.text || ''),
  }))
}

function canonicalOptions(options) {
  return (options || []).map((option) => ({
    label: option.label,
    text: inlineText(option.content),
  }))
}

function semanticMismatchForGroup({
  canonicalGroup,
  importedGroup,
  paperAsset,
  sourceCapture,
}) {
  const sourceSpans = new Map(
    sourceCapture.sourceSpans.map((span) => [span.sourceSpanId, span]),
  )
  const documentInputKeys = new Map(
    sourceCapture.documents.map((document) => [
      document.documentId,
      document.inputKey,
    ]),
  )
  const groupInputKeys = new Set(
    canonicalGroup.sourceMap.entries
      .flatMap((entry) => entry.sourceSpanRefs)
      .map((sourceSpanId) => sourceSpans.get(sourceSpanId)?.documentId)
      .map((documentId) => documentInputKeys.get(documentId))
      .filter(Boolean),
  )
  const structuredSourceKey = {
    reading: 'reading_structure',
    'application-writing': 'application_writing_capture',
    'continuation-writing': 'continuation_writing_capture',
  }[canonicalGroup.contractRef.familyContractId]
  const usesReviewedStructuredSource =
    structuredSourceKey && groupInputKeys.has(structuredSourceKey)
  const family = canonicalGroup.contractRef.familyContractId
  if (
    !usesReviewedStructuredSource
    && !['application-writing', 'continuation-writing'].includes(family)
    &&
    JSON.stringify(canonicalContentSignature(
      canonicalGroup,
      importedGroup,
      paperAsset,
    ))
    !== JSON.stringify(importedContentSignature(importedGroup, paperAsset))
  ) {
    return 'content order or text'
  }
  if (family === 'reading') {
    const canonicalQuestions = new Map(
      canonicalGroup.variant.questions.map((question) => [
        question.questionId,
        question,
      ]),
    )
    const canonicalSets = new Map(
      canonicalGroup.variant.choiceOwnership.sets.map((set) => [
        set.questionId,
        set,
      ]),
    )
    for (const questionId of importedGroup.questionIds) {
      const importedQuestion = paperAsset.content.questions[questionId]
      const canonicalQuestion = canonicalQuestions.get(questionId)
      if (
        inlineText(canonicalQuestion?.stem)
          !== canonicalizeVisibleEnglishTypography(
            importedQuestion?.stem || '',
          )
        || JSON.stringify(canonicalOptions(
          canonicalSets.get(questionId)?.options,
        )) !== JSON.stringify(importedOptions(importedQuestion?.options))
      ) {
        return `stem or options for ${questionId}`
      }
    }
  }
  if (family === 'seven-choices') {
    if (
      JSON.stringify(canonicalOptions(
        canonicalGroup.variant.choiceOwnership.options,
      )) !== JSON.stringify(importedOptions(importedGroup.optionBank))
    ) {
      return 'shared A-G bank'
    }
  }
  if (family === 'cloze') {
    const canonicalSets = new Map(
      canonicalGroup.variant.choiceOwnership.sets.map((set) => [
        set.questionId,
        set,
      ]),
    )
    for (const questionId of importedGroup.questionIds) {
      if (
        JSON.stringify(canonicalOptions(
          canonicalSets.get(questionId)?.options,
        )) !== JSON.stringify(importedOptions(
          paperAsset.content.questions[questionId]?.options,
        ))
      ) {
        return `options for ${questionId}`
      }
    }
  }
  if (['application-writing', 'continuation-writing'].includes(family)) {
    const task = paperAsset.content.writingTasks?.[importedGroup.writingTaskId]
    if (
      !task
      || canonicalGroup.variant.writingTaskId !== task.writingTaskId
      || canonicalGroup.variant.wordCountRuling.target !== task.wordCountTarget
    ) {
      return 'writing task identity or word-count ruling'
    }
    if (usesReviewedStructuredSource) return null
    const blocks = canonicalGroup.content.blocks
    if (family === 'application-writing') {
      if (groupInputKeys.has('question_docx')) {
        const prompt = inlineText(
          blocks.find((block) => block.nodeId?.endsWith(':prompt'))?.inlines,
        )
        const notice = inlineText(
          blocks.find((block) => block.nodeId?.endsWith(':notice'))?.inlines,
        )
        const givenTitle = inlineText(
          blocks.find((block) => block.nodeId?.endsWith(':given:title'))?.inlines,
        )
        const expectedGiven = typeof task.applicationGiven === 'string'
          ? canonicalizeVisibleEnglishTypography(task.applicationGiven)
          : ''
        if (
          prompt !== canonicalizeVisibleEnglishTypography(task.instruction)
          || !notice.startsWith('注意')
          || !notice.includes(String(task.wordCountTarget))
          || givenTitle !== expectedGiven
        ) {
          return 'application-writing prompt'
        }
        return null
      }
      if (
        inlineText(blocks.flatMap((block) => block.inlines || []))
          !== canonicalizeVisibleEnglishTypography(
            `${task.instruction}（词数${task.wordCountTarget}左右。）`,
          )
      ) {
        return 'application-writing prompt'
      }
    }
    if (
      family === 'continuation-writing'
      && (
        inlineText(blocks[0]?.inlines)
          !== canonicalizeVisibleEnglishTypography(task.materialText)
        || JSON.stringify(blocks.slice(1).map((block) =>
          inlineText(block.inlines)))
          !== JSON.stringify(
            (task.continuationStarters || []).map(
              (text) => canonicalizeVisibleEnglishTypography(text),
            ),
          )
      )
    ) {
      return 'continuation material or ordered starters'
    }
  }
  return null
}

function validateCanonicalImportPackageBinding({
  admission,
  packageData,
  paperAssetBytes,
  answerKeyBytes,
  canonicalRequest,
}) {
  const captureDocuments = admission.compilation.artifacts.sourceCapture.documents
  if (isTrustedDocxCanonicalImportRequest(canonicalRequest)) {
    const packageSource = packageData.sourceDocx?.buffer
    const packageDigest = Buffer.isBuffer(packageSource)
      || packageSource instanceof Uint8Array
      ? bytesSha256(packageSource)
      : null
    const requestSource = trustedDocxPublicationSourceAsset(canonicalRequest)
    const requestDigest = requestSource ? bytesSha256(requestSource) : null
    if (
      !packageDigest
      || !requestDigest
      || packageDigest !== requestDigest
      || !captureDocuments.some(
        (document) =>
          document.inputKey === 'source_docx' && document.sha256 === packageDigest,
      )
    ) {
      return {
        disposition: 'unsupported',
        diagnostics: [{
          code: 'CANONICAL_IMPORT_SOURCE_PACKAGE_UNBOUND',
          message: 'Canonical Source Capture does not bind the exact source_docx import file',
        }],
      }
    }
  } else if (isDocxPairCanonicalImportRequest(canonicalRequest)) {
    const packageSource = packageData.sourceDocx?.buffer
    const packageDigest = Buffer.isBuffer(packageSource)
      || packageSource instanceof Uint8Array
      ? bytesSha256(packageSource)
      : null
    const requestSource = docxPairPublicationSourceAsset(canonicalRequest)
    const requestDigest = requestSource ? bytesSha256(requestSource) : null
    if (
      !packageDigest
      || !requestDigest
      || packageDigest !== requestDigest
      || !captureDocuments.some(
        (document) =>
          document.inputKey === 'question_docx' && document.sha256 === packageDigest,
      )
    ) {
      return {
        disposition: 'unsupported',
        diagnostics: [{
          code: 'CANONICAL_IMPORT_SOURCE_PACKAGE_UNBOUND',
          message: 'Canonical Source Capture does not bind the exact question_docx import file',
        }],
      }
    }
  } else {
    for (const [inputKey, bytes] of [
      ['paper_asset', paperAssetBytes],
      ['official_answers', answerKeyBytes],
    ]) {
      const digest = Buffer.isBuffer(bytes) ? bytesSha256(bytes) : null
      if (
        !digest
        || !captureDocuments.some(
          (document) =>
            document.inputKey === inputKey && document.sha256 === digest,
        )
      ) {
        return {
          disposition: 'unsupported',
          diagnostics: [{
            code: 'CANONICAL_IMPORT_SOURCE_PACKAGE_UNBOUND',
            message: `Canonical Source Capture does not bind the exact ${inputKey} import file`,
          }],
        }
      }
    }
  }

  const paperAsset = packageData.paperAsset
  const importedGroups = Object.values(paperAsset.content.groups)
  const activeImportedGroups = importedGroups.filter(
    (group) => group.groupType !== 'listening',
  )
  const canonicalGroups =
    admission.compilation.artifacts.canonicalPaper.questionGroups
  const canonicalById = new Map(
    canonicalGroups.map((group) => [group.identity.groupId, group]),
  )
  if (
    canonicalGroups.length !== activeImportedGroups.length
    || canonicalById.size !== activeImportedGroups.length
  ) {
    return {
      disposition: 'unsupported',
      diagnostics: [{
        code: 'CANONICAL_IMPORT_GROUP_SET_MISMATCH',
        message: 'Canonical and imported active Question Group sets differ',
      }],
    }
  }
  for (const importedGroup of activeImportedGroups) {
    const canonicalGroup = canonicalById.get(importedGroup.groupId)
    const family = importedFamily(importedGroup, paperAsset)
    const canonicalQuestionIds =
      canonicalGroup?.questionRefs?.map(({ questionId }) => questionId) || []
    if (
      !canonicalGroup
      || !family
      || canonicalGroup.contractRef.familyContractId !== family
      || JSON.stringify(canonicalQuestionIds)
        !== JSON.stringify(importedGroup.questionIds || [])
    ) {
      return {
        disposition: 'unsupported',
        diagnostics: [{
          code: 'CANONICAL_IMPORT_GROUP_BINDING_MISMATCH',
          message: `Canonical Group does not close the imported identity and question order for ${importedGroup.groupId}`,
        }],
      }
    }
    const semanticMismatch = semanticMismatchForGroup({
      canonicalGroup,
      importedGroup,
      paperAsset,
      sourceCapture: admission.compilation.artifacts.sourceCapture,
    })
    if (semanticMismatch) {
      return {
        disposition: 'unsupported',
        diagnostics: [{
          code: 'CANONICAL_IMPORT_SEMANTIC_MISMATCH',
          message: `Canonical Group differs from imported ${semanticMismatch}: ${importedGroup.groupId}`,
        }],
      }
    }
  }

  const activeQuestionIds = new Set(
    activeImportedGroups.flatMap((group) => group.questionIds || []),
  )
  const canonicalAssertions = new Map(
    admission.compilation.artifacts.sourceCapture.assertions.map(
      (assertion) => [assertion.questionId, assertion.answer],
    ),
  )
  for (const [questionId, answer] of Object.entries(
    packageData.answerKey.answers || {},
  )) {
    if (
      activeQuestionIds.has(questionId)
      && canonicalAssertions.get(questionId) !== answer.answer
    ) {
      return {
        disposition: 'answer_conflict',
        diagnostics: [{
          code: 'CANONICAL_IMPORT_ANSWER_MISMATCH',
          message: `Canonical official answer differs from imported answer-key.json for ${questionId}`,
        }],
      }
    }
  }

  const importedListeningQuestionIds = new Set(
    importedGroups
      .filter((group) => group.groupType === 'listening')
      .flatMap((group) => group.questionIds || []),
  )
  const inactiveQuestionCount =
    admission.compilation.artifacts.normalizationReport
      .inactiveSourceClosures
      ?.reduce((total, closure) => total + closure.questionCount, 0) || 0
  if (
    importedListeningQuestionIds.size > 0
    && inactiveQuestionCount !== importedListeningQuestionIds.size
  ) {
    return {
      disposition: 'unsupported',
      diagnostics: [{
        code: 'CANONICAL_IMPORT_INACTIVE_BINDING_MISMATCH',
        message: 'Canonical inactive closures do not cover the imported listening question count',
      }],
    }
  }
  return null
}

function stagedCanonicalStore({ versionDir, ref }) {
  return {
    readPublishedRefs() {
      return { current: ref, latest: ref }
    },
    readVersionArtifact(_ref, relativePath) {
      const filePath = path.join(versionDir, relativePath)
      try {
        return readFileSync(filePath)
      } catch {
        return null
      }
    },
    readSourceAsset() {
      try {
        return readFileSync(path.join(versionDir, 'canonical/source-asset.bin'))
      } catch {
        return null
      }
    },
  }
}

function admitBoundCanonicalPackage({
  canonicalRequest,
  version,
  paperId,
  packageData,
  sourceAssetBytes,
  answerKeyBytes,
}) {
  const trustedDocxSource = trustedDocxPublicationSourceAsset(canonicalRequest)
  const docxPairSource = docxPairPublicationSourceAsset(canonicalRequest)
  const admission = admitCanonicalPaperImport({
    request: canonicalRequest,
    sourceAssetVersion: version,
    sourceAsset: trustedDocxSource ?? docxPairSource ?? sourceAssetBytes,
  })
  if (!admission.ok) return { failure: canonicalAdmissionFailure(admission) }
  if (admission.sealed.manifest.paperId !== paperId) {
    return {
      failure: canonicalAdmissionFailure({
        disposition: 'unsupported',
        diagnostics: [{
          code: 'CANONICAL_IMPORT_PAPER_ID_MISMATCH',
          message: 'Canonical Publication paper identity differs from the validated import package',
        }],
      }),
    }
  }
  const bindingFailure = validateCanonicalImportPackageBinding({
    admission,
    packageData,
    paperAssetBytes: sourceAssetBytes,
    answerKeyBytes,
    canonicalRequest,
  })
  if (bindingFailure) {
    return { failure: canonicalAdmissionFailure(bindingFailure) }
  }
  return { admission }
}

function validateUniversalNck1Binding({
  admission,
  packageData,
  expectedVisibleStructureDigest,
}) {
  const canonicalPaper = admission.compilation.artifacts.canonicalPaper
  const sourceCapture = admission.compilation.artifacts.sourceCapture
  const importedGroups = Object.values(packageData.paperAsset.content.groups)
  const canonicalGroups = canonicalPaper.questionGroups
  const hasListening = canonicalGroups.some((group) => group.contractRef.familyContractId === 'listening')
  const expectedGroupCount = hasListening ? 11 : 9
  if (importedGroups.length !== expectedGroupCount || canonicalGroups.length !== expectedGroupCount) {
    return {
      code: 'CANONICAL_IMPORT_GROUP_SET_MISMATCH',
      message: 'Universal NCK1 publication requires nine non-listening Groups and either both Listening Groups or neither',
    }
  }
  const canonicalById = new Map(canonicalGroups.map((group) => [
    group.identity.groupId,
    group,
  ]))
  for (const importedGroup of importedGroups) {
    const canonicalGroup = canonicalById.get(importedGroup.groupId)
    if (
      !canonicalGroup
      || canonicalGroup.contractRef.familyContractId
        !== importedFamily(importedGroup, packageData.paperAsset)
      || JSON.stringify(canonicalGroup.questionRefs.map(({ questionId }) => questionId))
        !== JSON.stringify(importedGroup.questionIds)
    ) {
      return {
        code: 'CANONICAL_IMPORT_GROUP_BINDING_MISMATCH',
        message: `Universal NCK1 Group identity differs from Canonical Paper: ${importedGroup.groupId}`,
      }
    }
  }
  const answers = Object.entries(packageData.answerKey.answers || {})
  const assertions = new Map(sourceCapture.assertions.map((assertion) => [
    assertion.questionId,
    assertion.answer,
  ]))
  if (
    answers.length !== (hasListening ? 65 : 45)
    || answers.some(([questionId, answer]) =>
      assertions.get(questionId) !== answer.answer)
  ) {
    return {
      code: 'CANONICAL_IMPORT_ANSWER_MISMATCH',
      message: 'Universal NCK1 publication requires every active authoritative answer',
    }
  }
  const listeningSlots = ['listening.short-dialogue', 'listening.long-form']
  const inactiveClosures = new Map((
    admission.compilation.artifacts.normalizationReport.inactiveSourceClosures || []
  ).map(
    (closure) => [closure.slotId, closure],
  ))
  if (listeningSlots.some((slotId) => {
    const binding = canonicalPaper.paperPlan.slotBindings.find(
      (candidate) => candidate.slotId === slotId,
    )
    const closure = inactiveClosures.get(slotId)
    return hasListening
      ? !canonicalGroups.some((group) => group.identity.groupId === binding?.groupRef?.groupId && group.contractRef.familyContractId === 'listening')
      : binding?.sourceState !== 'not_supplied' && closure?.status !== 'closed'
  })) {
    return {
      code: 'CANONICAL_IMPORT_INACTIVE_BINDING_MISMATCH',
      message: 'Universal NCK1 Listening must be explicitly not supplied or closed as inactive source',
    }
  }
  if (
    admission.consumers.screen.visibleStructureDigest
      !== expectedVisibleStructureDigest
  ) {
    return {
      code: 'CANONICAL_IMPORT_VISIBLE_STRUCTURE_MISMATCH',
      message: 'Canonical Publication visible structure differs from the Owner-approved revision',
    }
  }
  return null
}

function admitBoundUniversalNck1Package({
  canonicalRequest,
  version,
  paperId,
  packageData,
  expectedVisibleStructureDigest,
  listeningAudioBytes,
  playbackUi,
  externalListeningReviewProof,
}) {
  if (
    !isNck1MaterializationCanonicalImportRequest(canonicalRequest)
    && !isNck1AnalyzedPackageCanonicalImportRequest(canonicalRequest)
  ) {
    return {
      failure: canonicalAdmissionFailure({
        disposition: 'unsupported',
        diagnostics: [{
          code: 'NCK1_MATERIALIZATION_REQUEST_INVALID',
          message: 'Universal NCK1 publication requires one confirmed materialization request',
        }],
      }),
    }
  }
  const admission = admitCanonicalPaperImport({
    request: canonicalRequest,
    sourceAssetVersion: version,
    sourceAsset: nck1MaterializationPublicationSourceAsset(canonicalRequest),
    paperHeader: packageData.paperHeader,
    listeningAudioBytes,
    externalListeningReviewProof,
  })
  if (!admission.ok) return { failure: canonicalAdmissionFailure(admission) }
  if (playbackUi) {
    // Optional Screen derivative travels in the same atomic version directory;
    // it does not alter Source Capture, Candidate or approval identity.
    admission.sealed.playbackDerivatives = {
      [PUBLISHED_LISTENING_PLAYBACK_UI_FILE]: Buffer.from(JSON.stringify({ ...playbackUi, digest: digestJson(playbackUi) })),
    }
  }
  if (admission.sealed.manifest.paperId !== paperId) {
    return {
      failure: canonicalAdmissionFailure({
        disposition: 'unsupported',
        diagnostics: [{
          code: 'CANONICAL_IMPORT_PAPER_ID_MISMATCH',
          message: 'Canonical Publication paper identity differs from the approved universal import',
        }],
      }),
    }
  }
  const bindingFailure = validateUniversalNck1Binding({
    admission,
    packageData,
    expectedVisibleStructureDigest,
  })
  if (bindingFailure) {
    return {
      failure: canonicalAdmissionFailure({
        disposition: 'unsupported',
        diagnostics: [bindingFailure],
      }),
    }
  }
  return { admission }
}

function universalValidationReport(projection) {
  return {
    ok: true,
    paperId: projection.paperId,
    assetVersion: projection.candidate.interpretation.sourceAssetVersion,
    acceptedFiles: [],
    rejectedFiles: [],
    warnings: [],
    blockingIssues: [],
    structurePreview: [],
    readingGroups: getReadingChoiceGroups(projection.paperAsset).map((group) => ({
      groupId: group.groupId,
      title: group.title,
      questionIds: group.questionIds,
      defaultQuestionId: group.questionIds?.[0] || null,
    })),
    normalizationGroups: [],
    limits: {},
    generatedAt: new Date().toISOString(),
  }
}

export function publishUniversalNck1Import(options) {
  const legacyRenderer = typeof options.legacyRendererBuildId === 'string'
    && options.legacyRendererBuildId === options.approvedIdentity?.rendererBuildId
  if ((!options.approvedReviewSubject && !legacyRenderer) || typeof options.withPreparedReviewSubject !== 'function') {
    throw Object.assign(new Error('Publication requires the original Review subject and live shipping guard'), {
      code: 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', reasonCode: 'MISSING_BASELINE', status: 409,
    })
  }
  if (options.sealedPublicationCommitment) {
    const restored = restoreSealedReviewPublication({
      directory: options.reviewRootDir,
      revision: { ...options.approvedIdentity, id: options.approvedIdentity.revisionId, manifest: options.approvedManifest },
      ...options.sealedPublicationCommitment,
    })
    const { packageData, preparedFacts, manifest } = restored
    const identity = options.approvedIdentity
    if (!options.approvedReviewSubject || digestJson(options.approvedReviewSubject.components.consumer) !== manifest.payloadDigest) {
      throw Object.assign(new Error('Sealed publication differs from the approved preview'), {
        code: 'IMPORT_REVIEW_SEALED_PUBLICATION_INVALID', reasonCode: 'BASELINE_UNTRUSTED', publicationNotWritten: true,
      })
    }
    if (packageData.sourceReferencesBytes) packageData.sourceReferenceApproval = {
      schemaVersion: 'source-reference-publication-v1', paperName: options.approvedManifest.paperName,
      approvalId: identity.approvalId, revisionId: identity.revisionId, bundleDigest: identity.bundleDigest,
      sourceDigest: identity.sourceDigest, candidateDigest: identity.candidateDigest,
      materializationDigest: manifest.materializationDigest, sourceReferencesDigest: `sha256:${createHash('sha256')
        .update(packageData.sourceReferencesBytes).digest('hex')}`,
    }
    if (packageData.frozenProducts) packageData.pdfProductApproval = {
      manifestDigest: packageData.frozenProducts.digest, approvalId: identity.approvalId,
      revisionId: identity.revisionId, bundleDigest: identity.bundleDigest,
    }
    packageData.fileStorage = options.fileStorage
    return publishUniversalNck1ImportFacts(options, {
      packageData, preparedFacts, importProfile: manifest.importProfile, paperId: identity.paperId,
      sealedReviewPublication: restored,
      publicValidation: { ok: true, paperId: identity.paperId, assetVersion: packageData.paperAsset.paper.assetVersion,
        acceptedFiles: [], rejectedFiles: [], warnings: [], blockingIssues: [], structurePreview: [],
        readingGroups: getReadingChoiceGroups(packageData.paperAsset).map(group => ({
          groupId: group.groupId, title: group.title, questionIds: group.questionIds,
          defaultQuestionId: group.questionIds?.[0] || null,
        })), normalizationGroups: [], limits: {}, generatedAt: new Date().toISOString() },
    })
  }
  return withSealedReviewSnapshot(options.reviewRootDir, options.approvedManifest.files, snapshot => {
    const changed = snapshot.fileEvidence.find(file => {
      const expected = options.approvedManifest.files.find(item => item.path === file.path)
      return file.sha256 !== expected.sha256 || file.byteLength !== expected.byteLength
    })
    if (changed) throw Object.assign(new Error(`Approved Review file bytes changed: ${changed.path}`), {
      code: 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', reasonCode: 'SEALED_FILE_CHANGED', status: 409,
    })
    return publishUniversalNck1ImportSnapshot({ ...options, reviewRootDir: snapshot.directory })
  })
}

function prepareUniversalNck1ImportSnapshot({
  reviewRootDir, approvedReviewSubject, approvedIdentity, approvedManifest = null,
  fileStorage = null, canonicalRequest,
}) {
  let projection
  try {
    projection = approvedIdentity?.approvalId && approvedManifest
      ? buildNck1SealedReviewProjection(reviewRootDir, approvedIdentity,
        { requireAnalyses: true, manifest: approvedManifest })
      : buildNck1ReviewProjection(reviewRootDir, {
        requireAnalyses: true, expectedCandidateDigest: approvedIdentity?.candidateDigest,
      })
  } catch (error) {
    if (error.code !== 'IMPORT_REVIEW_PROJECTION_MISMATCH') throw error
    return canonicalAdmissionFailure({
      disposition: 'unsupported',
      diagnostics: [{ code: 'IMPORT_REVIEW_APPROVAL_IDENTITY_MISMATCH',
        message: 'Local universal Candidate does not match the exact Owner-approved identity' }],
    })
  }
  const projectedDifferences = approvedReviewSubject ? reviewContentDifferences(approvedReviewSubject.components.consumer,
    buildProductPreviewPayload({ id: approvedReviewSubject.revisionId },
      reviewProjectionForTrustedBaseline(approvedReviewSubject, projection))).differences : []
  if (projectedDifferences.length) {
    throw Object.assign(new Error('Publisher projection differs from the original Review subject'), {
      code: 'IMPORT_REVIEW_PUBLICATION_CONTENT_REJECTED', reasonCode: 'SUBJECT_CHANGED',
      differences: projectedDifferences, status: 409, publicationNotWritten: true,
    })
  }
  let sourceReferenceApproval = null
  if (projection.config.pdfProductsRequired && !projection.frozenProducts) throw new Error('新卷必须先冻结四款 PDF 并提交 Review')
  let pdfProductApproval = null
  if (projection.config.headerTitle !== undefined || projection.sourceReferencesBytes || projection.frozenProducts
    || approvedManifest?.files?.some(file => [SOURCE_REFERENCES_FILE, PRODUCT_MANIFEST].includes(file.path))) {
    const manifest = validateReviewBundleManifest(approvedManifest)
    if (manifest.bundleDigest !== approvedIdentity?.bundleDigest || manifest.paperId !== projection.paperId
      || manifest.paperName !== projection.paperName
      || manifest.sourceDigest !== projection.sourceDigest || manifest.candidateDigest !== projection.candidateDigest
      || !approvedIdentity.approvalId || !approvedIdentity.revisionId) {
      throw new Error('Source references require the exact approved Review bundle')
    }
    const inventory = reviewBundleFilePathsForProjection(reviewRootDir, projection)
    if (inventory.length !== manifest.files.length || inventory.some(file => !manifest.files.some(actual =>
      actual.path === file.path && actual.role === file.role && actual.mediaType === file.mediaType))) {
      throw new Error('Approved Review inventory does not match the publication workspace')
    }
    if (projection.frozenProducts && (fileStorage?.schemaVersion !== 'review-file-storage-v1'
      || fileStorage.bundleDigest !== manifest.bundleDigest || !fileStorage.store
      || Object.keys(fileStorage.files || {}).length !== manifest.files.length
      || manifest.files.some(file => ['sha256', 'byteLength', 'mediaType'].some(key => fileStorage.files[file.path]?.[key] !== file[key])))) {
      throw new Error('Publication requires all approved files in formal storage before committing')
    }
    for (const file of manifest.files) {
      // Publish the already validated snapshot for this file, not a second read.
      const bytes = file.path === SOURCE_REFERENCES_FILE ? projection.sourceReferencesBytes
        : projection.sourceReferenceFigureFiles?.[file.path] || projection.frozenProducts?.bytes[file.path]
          || readReviewFileSync(resolveReviewFile(reviewRootDir, file.path), file.path, file)
      if (bytes.byteLength !== file.byteLength || `sha256:${createHash('sha256').update(bytes).digest('hex')}` !== file.sha256) {
        throw new Error(`Approved Review file bytes changed: ${file.path}`)
      }
      if (projection.config.headerTitle !== undefined && file.path === 'config.json'
        && digestJson(JSON.parse(Buffer.from(bytes).toString('utf8'))) !== digestJson(projection.config)) {
        throw new Error('Approved header title configuration differs from the projected snapshot')
      }
    }
    if (projection.frozenProducts) pdfProductApproval = {
      manifestDigest: projection.frozenProducts.digest,
      approvalId: approvedIdentity.approvalId,
      revisionId: approvedIdentity.revisionId,
      bundleDigest: manifest.bundleDigest,
    }
    if (projection.sourceReferencesBytes) sourceReferenceApproval = {
      schemaVersion: 'source-reference-publication-v1',
      paperName: projection.paperName,
      approvalId: approvedIdentity.approvalId,
      revisionId: approvedIdentity.revisionId,
      bundleDigest: manifest.bundleDigest,
      sourceDigest: projection.sourceDigest,
      candidateDigest: projection.candidateDigest,
      materializationDigest: digestJson(projection.materialization),
      sourceReferencesDigest: projection.sourceReferencesDigest,
    }
  }
  // The immutable descriptor is part of the Candidate/Owner identity. These
  // exact bytes are sealed before any DB or latest mutation; no ASR replay.
  const listeningAudioBytes = projection.materialization.listening.state === 'captured'
    ? projection.listeningAudioBytes
      || new Uint8Array(readFileSync(path.join(reviewRootDir, LISTENING_AUDIO_PATHS.playback)))
    : null
  const expectedIdentity = {
    sourceDigest: projection.sourceDigest,
    candidateDigest: projection.candidateDigest,
    visibleStructureDigest: projection.visibleStructureDigest,
    ...(projection.importProfile
      ? {
          importProfile: projection.importProfile,
          paragraphSummariesDigest: projection.paragraphSummariesDigest,
          publicSearchMetadataDigest: projection.publicSearchMetadataDigest,
          ...(projection.analysisDigest ? { analysisDigest: projection.analysisDigest } : {}),
        }
      : { analysisDigest: projection.analysisDigest }),
  }
  if (
    !approvedIdentity
    || Object.entries(expectedIdentity).some(
      ([key, value]) => approvedIdentity[key] !== value,
    )
  ) {
    return canonicalAdmissionFailure({
      disposition: 'unsupported',
      diagnostics: [{
        code: 'IMPORT_REVIEW_APPROVAL_IDENTITY_MISMATCH',
        message: 'Local universal Candidate does not match the exact Owner-approved identity',
      }],
    })
  }
  const requestConfirmation = canonicalRequest?.nck1MaterializationConfirmation
  if (
    requestConfirmation?.sourceDigest !== projection.sourceDigest
    || requestConfirmation?.candidateDigest !== projection.candidateDigest
  ) {
    return canonicalAdmissionFailure({
      disposition: 'unsupported',
      diagnostics: [{
        code: 'NCK1_MATERIALIZATION_REQUEST_IDENTITY_MISMATCH',
        message: 'Canonical request does not bind the exact Owner-approved source and Candidate',
      }],
    })
  }
  const packageData = buildNck1CompatibilityPackage({
    config: projection.config,
    manifest: projection.manifest,
    materialization: projection.materialization,
    answerCorrections: projection.answerCorrections,
    answerCorrectionsJson: projection.answerCorrectionsJson,
    sourceProvenance: projection.sourceProvenance,
    sourceAssetVersion: projection.candidate.interpretation.sourceAssetVersion,
    analysisSidecars: projection.analysisSidecars,
    paragraphSummariesBytes: projection.paragraphSummariesBytes,
    publicSearchMetadataBytes: projection.publicSearchMetadataBytes,
    sourceReferencesBytes: projection.sourceReferencesBytes,
    sourceReferenceFigureFiles: projection.sourceReferenceFigureFiles,
    sourceReferenceApproval,
    frozenProducts: projection.frozenProducts,
    pdfProductApproval,
    paginationPlan: projection.paginationPlan,
    paginationBindingIdentity: projection,
  })
  packageData.fileStorage = fileStorage
  const playback = projection.sourceInput.listeningAudio || projection.analyzedPackage?.listeningAudio
  const playbackUi = playback ? {
    playbackAudioSha256: playback.sha256,
    durationSeconds: playback.durationSeconds,
    segments: reviewedPlaybackSegments(projection.reviewedListening),
  } : null
  return {
    packageData,
    publicValidation: universalValidationReport(projection),
    preparedFacts: {
      candidate: {
        interpretation: { sourceAssetVersion: projection.candidate.interpretation.sourceAssetVersion },
        source: { sha256: projection.candidate.source.sha256 },
      },
      materializationDigest: digestJson(projection.materialization),
      manifest: projection.manifest,
      config: projection.config,
      paginationPlan: projection.paginationPlan,
    },
    importProfile: projection.importProfile,
    paperId: projection.paperId,
    visibleStructureDigest: projection.visibleStructureDigest,
    listeningAudioBytes,
    playbackUi,
  }
}

function publishUniversalNck1ImportSnapshot(options) {
  const facts = prepareUniversalNck1ImportSnapshot(options)
  // Preserve the existing unsupported-admission result without entering writer.
  if (!facts.packageData) return facts
  return publishUniversalNck1ImportFacts(options, facts)
}

// No projection/raw Candidate can enter these writer callback closures.
function publishUniversalNck1ImportFacts({
  approvedReviewSubject, withPreparedReviewSubject, approvedIdentity, approvedManifest = null,
  canonicalRequest, db, paperAssetsDir, forceDbFailure = false, failurePoint = null,
  onPrepared = null, externalListeningReviewProof = null, sealedPublicationProof = null,
  sealedPublicationCommitment = null, pdfPackFrom = null,
  targetVisibility = 'public',
}, { packageData, publicValidation, preparedFacts, importProfile, paperId,
  visibleStructureDigest, listeningAudioBytes, playbackUi, sealedReviewPublication }) {
  markPublicationStep('restore')
  if (pdfPackFrom) packageData.pdfPackFrom = pdfPackFrom
  return publishPreparedPaperImport({
    db,
    paperAssetsDir,
    targetVisibility,
    packageData,
    publicValidation,
    sealedNormalizedGroupsSidecar: preparedFacts.sealedCompatibility?.normalizedGroupsSidecar,
    answerCorrections: answerCorrectionPublication(packageData.answerCorrectionsJson, approvedIdentity),
    forceDbFailure,
    failurePoint,
    onPrepared,
    validatePrepared(snapshot) {
      if (approvedReviewSubject) assertPreparedReviewContent({ ...snapshot, subject: approvedReviewSubject,
        preparedFacts, approvedIdentity, approvedManifest })
    },
    withPreparedWrite(snapshot, write) {
      return withPreparedReviewSubject({ ...snapshot,
        reviewGuard: approvedReviewSubject ? 'content_binding' : 'legacy_renderer' }, () => {
        const outputInventory = approvedReviewSubject ? assertPreparedReviewContent({ ...snapshot, subject: approvedReviewSubject,
          preparedFacts, approvedIdentity, approvedManifest }) : null
        return write(outputInventory)
      })
    },
    verifyAnalysisSidecars: Boolean(approvedIdentity.analysisDigest),
    requireParagraphSummaries: Boolean(importProfile),
    admitPackage(version) {
      if (sealedReviewPublication) {
        try {
          return { admission: admitApprovedSealedCanonicalPublication({
            sealed: sealedReviewPublication.sealed, sourceAssetVersion: version,
            approval: approvedIdentity, consumerRefs: sealedReviewPublication.manifest.consumerRefs,
            proof: sealedPublicationProof, manifestDigest: sealedPublicationCommitment?.commitment,
            previewDigest: sealedPublicationCommitment?.previewDigest,
          }) }
        } catch (error) {
          return { failure: canonicalAdmissionFailure({ disposition: 'blocked',
            diagnostics: error.diagnostics || [{ code: error.code, message: error.message }] }) }
        }
      }
      return admitBoundUniversalNck1Package({
        canonicalRequest,
        version,
        paperId,
        packageData,
        expectedVisibleStructureDigest: visibleStructureDigest,
        listeningAudioBytes,
        playbackUi,
        externalListeningReviewProof,
      })
    },
  })
}

export function publishPaperImportPackage({
  files,
  db,
  paperAssetsDir,
  canonicalRequest,
  forceDbFailure = false,
  failurePoint = null,
  docxSourceMediaCaptureOptions = {},
  captureDocxSourceMediaImpl = captureDocxSourceMedia,
}) {
  const validation = validatePaperImportPackage(files)
  if (validation.ok && validation.packageData.sourceDocx.kind === 'docx') {
    try {
      validation.packageData.sourceDocx.mediaCapture = captureDocxSourceMediaImpl({
        fileName: validation.packageData.sourceDocx.fileName,
        buffer: validation.packageData.sourceDocx.buffer,
        paperAsset: validation.packageData.paperAsset,
        ...docxSourceMediaCaptureOptions,
      })
    } catch (error) {
      validation.ok = false
      validation.blockingIssues.push(makePaperImportIssue(
        'blocking',
        'docx.sourceMediaCaptureFailed',
        `${validation.packageData.sourceDocx.fileName} 的内嵌图像/形状原料提取失败。`,
        {
          fileName: validation.packageData.sourceDocx.fileName,
          suggestedFix: error instanceof Error ? error.message : String(error),
        },
      ))
    }
  }
  const publicValidation = makePublicValidationReport(validation)
  if (!validation.ok) {
    return {
      ok: false,
      status: 'validation_failed',
      validation: publicValidation,
      publish: null,
    }
  }

  const sourceAssetFile = files.find(
    (file) => file.fileName === 'paper-asset.json' && Buffer.isBuffer(file.buffer),
  )
  const answerKeyFile = files.find(
    (file) => file.fileName === 'answer-key.json' && Buffer.isBuffer(file.buffer),
  )
  return publishPreparedPaperImport({
    db,
    paperAssetsDir,
    packageData: validation.packageData,
    publicValidation,
    forceDbFailure,
    failurePoint,
    admitPackage(version) {
      return admitBoundCanonicalPackage({
        canonicalRequest,
        version,
        paperId: validation.packageData.paperAsset.paper.paperId,
        packageData: validation.packageData,
        sourceAssetBytes: sourceAssetFile?.buffer,
        answerKeyBytes: answerKeyFile?.buffer,
      })
    },
  })
}

function publishPreparedPaperImport({
  db,
  paperAssetsDir,
  packageData,
  publicValidation,
  admitPackage,
  forceDbFailure = false,
  failurePoint = null,
  onPrepared = null,
  withPreparedWrite = null,
  validatePrepared = null,
  verifyAnalysisSidecars = false,
  requireParagraphSummaries = false,
  sealedNormalizedGroupsSidecar = null,
  answerCorrections = null,
  targetVisibility = 'public',
}) {
  const paperId = packageData.paperAsset.paper.paperId
  if (!['staff', 'public'].includes(targetVisibility)) throw new Error('Invalid publication visibility')
  const staff = targetVisibility === 'staff'
  assertPaperImportVisibility(db, paperId, targetVisibility)
  // A structured failure (not a throw) lets Review promotion mark this
  // deterministic input error failed and release its guard and slot.
  const alias = bankQuestionIdAlias(packageData.paperAsset)
  if (alias) return canonicalAdmissionFailure({ disposition: 'unsupported', diagnostics: [alias] })
  if (staff) assertNoOwnershipJournal(paperAssetsDir, paperId, null)
  const preflightVersion = computeNextPublishVersion({
    db,
    paperAssetsDir,
    paperId,
  })
  const preflightAdmission = admitPackage(preflightVersion)
  if (preflightAdmission.failure) return preflightAdmission.failure
  if (packageData.paginationPlanBinding) {
    packageData.paginationPlanBinding.canonicalSourceDigest =
      preflightAdmission.admission.sealed.manifest.sourceAssetDigest
  }
  const recovery = staff ? {} : recoverInterruptedPaperImportPublish({
    db,
    paperAssetsDir,
    paperId,
    validateCommittedAssets: verifyAnalysisSidecars || requireParagraphSummaries
      ? (targetVersion) => {
          if (verifyAnalysisSidecars) assertPaperImportAnalysisSidecars({
            baseDir: path.join(
              paperAssetsDir,
              paperId,
              'versions',
              `v${targetVersion}`,
            ),
            packageData,
            version: targetVersion,
          })
          if (requireParagraphSummaries) assertPaperImportParagraphSummaries({
            baseDir: path.join(paperAssetsDir, paperId, 'versions', `v${targetVersion}`),
            packageData,
          })
          if (requireParagraphSummaries) assertPaperImportPublicSearchMetadata({
            baseDir: path.join(paperAssetsDir, paperId, 'versions', `v${targetVersion}`),
            packageData,
          })
          assertPaperImportPaginationPlan({
            baseDir: path.join(paperAssetsDir, paperId, 'versions', `v${targetVersion}`),
            packageData,
          })
          if (verifyAnalysisSidecars) assertPaperImportAnalysisSidecars({
            baseDir: path.join(paperAssetsDir, paperId, 'latest'),
            packageData,
            version: targetVersion,
          })
          if (requireParagraphSummaries) assertPaperImportParagraphSummaries({
            baseDir: path.join(paperAssetsDir, paperId, 'latest'),
            packageData,
          })
          if (requireParagraphSummaries) assertPaperImportPublicSearchMetadata({
            baseDir: path.join(paperAssetsDir, paperId, 'latest'),
            packageData,
          })
          assertPaperImportPaginationPlan({
            baseDir: path.join(paperAssetsDir, paperId, 'latest'),
            packageData,
          })
          const current = getCurrentCanonicalPublication(db, paperId)
          const consumers = loadCanonicalOnlyConsumers({ ref: current,
            store: createFileSystemCanonicalPublicationStore({ rootDir: paperAssetsDir, db }) })
          readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(consumers)[0],
            expected: packageData.sourceReferenceApproval })
          for (const baseDir of [path.join(paperAssetsDir, paperId, 'versions', `v${targetVersion}`),
            path.join(paperAssetsDir, paperId, 'latest')]) assertPaperImportSourceReferences({ baseDir, packageData })
        }
      : null,
  })

  if (recovery.finalized && recovery.operation === 'publish') {
    const current = getCurrentCanonicalPublication(db, paperId)
    const retry = admitPackage(current?.sourceAssetVersion ?? recovery.targetVersion)
    if (retry.failure) return retry.failure
    if (
      !current
      || current.sourceAssetVersion !== recovery.targetVersion
      || current.publicationDigest !== retry.admission.sealed.manifest.publicationDigest
    ) {
      return canonicalAdmissionFailure({
        disposition: 'unsupported',
        diagnostics: [{
          code: 'CANONICAL_PUBLICATION_IDENTITY_CONFLICT',
          message: 'Retry identity conflicts with the committed canonical Publication',
        }],
      })
    }
    const consumers = loadCanonicalOnlyConsumers({
      ref: current,
      store: createFileSystemCanonicalPublicationStore({
        rootDir: paperAssetsDir,
        db,
      }),
    })
    const versionName = recovery.targetVersionName
    if (onPrepared) {
      onPrepared({
        assetVersion: recovery.targetVersion,
        versionName,
        canonicalPublicationDigest: current.publicationDigest,
      })
    }
    const versionDir = path.join(paperAssetsDir, paperId, 'versions', versionName)
    const publishReport = JSON.parse(
      readFileSync(path.join(versionDir, 'publish-report.json'), 'utf8'),
    )
    return {
      ok: true,
      status: 'idempotent',
      validation: publicValidation,
      publish: {
        ...publishReport,
        latestDir: path.join(paperAssetsDir, paperId, 'latest'),
        versionDir,
        canonicalPublicationDigest: current.publicationDigest,
        consumers,
      },
    }
  }

  const version = computeNextPublishVersion({
    db,
    paperAssetsDir,
    paperId,
  })
  const admissionResult = version === preflightVersion
    ? preflightAdmission
    : admitPackage(version)
  if (admissionResult.failure) return admissionResult.failure
  const admission = admissionResult.admission
  // Recovery can advance the version; bind the actual admitted source again.
  if (packageData.paginationPlanBinding) {
    packageData.paginationPlanBinding.canonicalSourceDigest = admission.sealed.manifest.sourceAssetDigest
  }
  const publishReport = {
    ok: true,
    paperId,
    assetVersion: version,
    versionName: `v${version}`,
    canonicalPublicationDigest: admission.sealed.manifest.publicationDigest,
    ...(packageData.sourceReferenceApproval ? { sourceReferencePublication: packageData.sourceReferenceApproval } : {}),
    ...(answerCorrections ? { answerCorrections } : {}),
    ...(packageData.pdfProductApproval ? { pdfProducts: packageData.pdfProductApproval } : {}),
    ...(packageData.pdfPackFrom ? { pdfPackFrom: packageData.pdfPackFrom } : {}),
    ...(packageData.fileStorage ? { fileStorage: packageData.fileStorage } : {}),
    searchHref: '/?q=2024%20九省联考',
    generatedAt: new Date().toISOString(),
  }

  markPublicationStep('admit')
  if (validatePrepared) validatePrepared({ packageData, admission, version, publishReport, validationReport: publicValidation })
  markPublicationStep('check_content')
  if (onPrepared) {
    onPrepared({
      assetVersion: version,
      versionName: publishReport.versionName,
      canonicalPublicationDigest: admission.sealed.manifest.publicationDigest,
    })
  }

  const write = (outputInventory = null) => {
  markPublicationStep('check_content_again')
  let writtenVersion = null
  let latestSwap = null
  let dbCommitted = false
  let transactionStarted = false
  let reservedStage = null
  let reservedObservation = null
  let ownershipBefore
  const staffTarget = staff ? {
    versionName: publishReport.versionName, canonicalPublicationDigest: publishReport.canonicalPublicationDigest,
  } : null
  try {
    if (staff) {
      db.exec('BEGIN IMMEDIATE')
      transactionStarted = true
      ownershipBefore = beginOwnershipWrite(db)
      assertPaperImportVisibility(db, paperId, targetVisibility)
    }
    writtenVersion = writePaperImportVersion({
      paperAssetsDir,
      packageData,
      validationReport: publicValidation,
      publishReport,
      version,
      canonicalPublication: admission.sealed,
      outputInventory,
      sealedNormalizedGroupsSidecar,
      forceFailureAt: failurePoint,
      beforeVersionCommit({ tempDir, versionDir, versionName, tempVersionIdentity }) {
        if (!staff) {
          db.exec('BEGIN IMMEDIATE')
          transactionStarted = true
          ownershipBefore = beginOwnershipWrite(db)
        }
        assertNoOwnershipJournal(paperAssetsDir, paperId)
        assertPaperImportVisibility(db, paperId, targetVisibility)
        if (version !== computeNextPublishVersion({ db, paperAssetsDir, paperId })
          || lstatSync(versionDir, { throwIfNoEntry: false })) {
          throw Object.assign(new Error(`Immutable ${versionName} admission is stale`), { code: 'CANONICAL_PUBLICATION_VERSION_CONFLICT' })
        }
        reservedObservation = beginPaperImportPublish({
          paperAssetsDir,
          paperId,
          versionName,
          tempVersionDir: tempDir,
          tempVersionIdentity,
          staffDigest: staffTarget?.canonicalPublicationDigest,
        })
        reservedStage = path.basename(tempDir)
      },
    })
    markPublicationStep('version_files')
    if (failurePoint === 'process-exit-after-version-rename') {
      process.exit(87)
    }
    if (verifyAnalysisSidecars) {
      assertPaperImportAnalysisSidecars({
        baseDir: writtenVersion.versionDir,
        packageData,
        version,
      })
      assertPaperImportPaginationPlan({ baseDir: writtenVersion.versionDir, packageData })
    }
    if (requireParagraphSummaries) {
      assertPaperImportParagraphSummaries({ baseDir: writtenVersion.versionDir, packageData })
      assertPaperImportPublicSearchMetadata({ baseDir: writtenVersion.versionDir, packageData })
      assertPaperImportPaginationPlan({ baseDir: writtenVersion.versionDir, packageData })
    }

    const canonicalRef = {
      paperId,
      versionName: writtenVersion.versionName,
      sourceAssetVersion: version,
      publicationDigest: admission.sealed.manifest.publicationDigest,
    }
    const stagedConsumers = loadCanonicalOnlyConsumers({
      ref: canonicalRef,
      store: stagedCanonicalStore({
        versionDir: writtenVersion.versionDir,
        ref: canonicalRef,
      }),
    })

    markPublicationStep('check_version_files')
    const retirements = staff ? undefined : captureOwnershipSelectorChange(db, paperAssetsDir, paperId, ownershipBefore)
    const previousCurrent = assertPaperImportVisibility(db, paperId, targetVisibility)
    const oldLatest = path.join(paperAssetsDir, paperId, 'latest')
    let previous = null
    let unregisteredPrevious
    if (!staff && lstatSync(oldLatest, { throwIfNoEntry: false })) {
      previous = importPreviousBinding(db, paperId, previousCurrent)
      if (!previous && !hasImportRegistrations(db, paperId)) {
        unregisteredPrevious = captureUnregisteredImportLatest(oldLatest, paperId)
        previous = unregisteredPrevious.binding
      }
      if (!previous) throw new Error(`Ambiguous predecessor for publication ${paperId}`)
    }
    ensurePaperImportDatabaseShape(db)
    upsertPaperAssetToDb(db, {
      ...packageData,
      paperAsset: writtenVersion.artifacts.paperAsset,
      answerKey: writtenVersion.artifacts.answerKey,
      readingAnalysis: writtenVersion.artifacts.readingAnalysis,
    }, version, { answerCorrections: answerCorrections?.declaration, targetVisibility })
    if (forceDbFailure || failurePoint === 'db-write') {
      throw new Error(
        forceDbFailure
          ? 'Forced C7 DB failure for rollback proof'
          : 'Forced db-write failure',
      )
    }
    db.prepare(
      `
      INSERT INTO paper_import_runs (id, paper_id, asset_version, status, validation_report_json, publish_report_json)
      VALUES (?, ?, ?, 'published', ?, ?)
      `,
    ).run(`pir-${randomUUID()}`, paperId, version, JSON.stringify(publicValidation), JSON.stringify(publishReport))
    recordCanonicalPublicationCurrent(db, canonicalRef, targetVisibility)
    markPublicationStep('bank_rows')
    if (!staff) latestSwap = swapPaperImportLatest({
      paperAssetsDir,
      paperId,
      versionDir: writtenVersion.versionDir,
      canonicalRef,
      previous,
      unregisteredPrevious,
      reservedStage,
      reservedObservation,
      onJournalReserved(observation) { reservedObservation = observation },
      deferCleanup: true,
      forceFailureAt: failurePoint,
    })
    if (latestSwap && verifyAnalysisSidecars) {
      assertPaperImportAnalysisSidecars({
        baseDir: latestSwap.latestDir,
        packageData,
        version,
      })
      assertPaperImportPaginationPlan({ baseDir: latestSwap.latestDir, packageData })
    }
    if (latestSwap && requireParagraphSummaries) {
      assertPaperImportParagraphSummaries({ baseDir: latestSwap.latestDir, packageData })
      assertPaperImportPublicSearchMetadata({ baseDir: latestSwap.latestDir, packageData })
      assertPaperImportPaginationPlan({ baseDir: latestSwap.latestDir, packageData })
    }
    readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(stagedConsumers)[0],
      expected: packageData.sourceReferenceApproval })
    readPublishedProducts({ db, paperAssetsDir, consumption: Object.values(stagedConsumers)[0], required: Boolean(packageData.frozenProducts) })
    assertPaperImportSourceReferences({ baseDir: writtenVersion.versionDir, packageData })
    if (latestSwap) assertPaperImportSourceReferences({ baseDir: latestSwap.latestDir, packageData })
    if (failurePoint === 'process-exit-after-latest-swap' && !staff) {
      process.exit(86)
    }
    markPublicationStep('check_before_commit')
    refreshPublishedOwnership(db, paperAssetsDir, paperId, ownershipBefore, retirements)
    markPublicationStep('ownership')
    db.exec('COMMIT')
    markPublicationStep('commit')
    transactionStarted = false
    dbCommitted = true
    if (failurePoint === 'after-commit' || failurePoint === 'committed-reload') {
      const error = new Error('Forced committed canonical reload failure')
      error.code = 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE'
      throw error
    }
    const consumers = loadCanonicalOnlyConsumers({
      ref: canonicalRef,
      store: createFileSystemCanonicalPublicationStore({
        rootDir: paperAssetsDir,
        db,
      }),
    })
    readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(consumers)[0],
      expected: packageData.sourceReferenceApproval })
    readPublishedProducts({ db, paperAssetsDir, consumption: Object.values(consumers)[0], required: Boolean(packageData.frozenProducts) })
    if (latestSwap) {
      withPublicationJournalLock(db, paperAssetsDir, paperId, importOwnershipJournal, () => {
        assertPaperImportSourceReferences({ baseDir: latestSwap.latestDir, packageData })
        verifyPublishedOwnership(db, paperAssetsDir, paperId)
        commitPaperImportLatestSwap(latestSwap)
      })
    }
    if (staffTarget) {
      const committed = recoverPaperImportWithJournalLock({
        db, paperAssetsDir, paperId, staffTarget,
        validateCommittedAssets() { assertPaperImportSourceReferences({ baseDir: writtenVersion.versionDir, packageData }) },
      }, { originalObservation: reservedObservation })
      if (!committed.finalized) throw new Error(`Version-only publication journal is missing for ${paperId}`)
    }
    markPublicationStep('check_after_commit')

    return {
      ok: true,
      status: 'published',
      validation: publicValidation,
      publish: {
        ...publishReport,
        ...(latestSwap ? { latestDir: latestSwap.latestDir } : {}),
        versionDir: writtenVersion.versionDir,
        canonicalPublicationDigest:
          admission.sealed.manifest.publicationDigest,
        consumers,
      },
    }
  } catch (error) {
    if (transactionStarted && db.isTransaction) db.exec('ROLLBACK')
    // Keep staff state for retained promotion recovery. A rejected reservation
    // has no right to recover or delete files from another publication.
    if (staff || !reservedStage || error.journalInstalled || error.preserveRecoveryState) throw error
    let recovered = false
    if (!dbCommitted) {
      try {
        recovered = recoverPaperImportWithJournalLock({ db, paperAssetsDir, paperId },
          { originalObservation: reservedObservation }).recovered
      } catch {
        // Preserve the original publish failure and remaining recovery evidence.
      }
    }
    if (writtenVersion && recovered) {
      if (error?.code?.startsWith('CANONICAL_')) {
        return canonicalAdmissionFailure({
          disposition: 'unsupported',
          diagnostics: error.diagnostics?.length
            ? error.diagnostics
            : [{ code: error.code, message: error.message }],
        })
      }
      try {
        ensurePaperImportDatabaseShape(db)
        db.prepare(
          `
          INSERT INTO paper_import_runs (id, paper_id, asset_version, status, validation_report_json, publish_report_json, error_message)
          VALUES (?, ?, ?, 'failed', ?, '{}', ?)
          `,
        ).run(
          `pir-${randomUUID()}`,
          paperId,
          version,
          JSON.stringify(publicValidation),
          error instanceof Error ? error.message : String(error),
        )
      } catch {
        // Failure recording must not hide the publish failure.
      }
    }
    throw error
  }
  }
  return withPreparedWrite ? withPreparedWrite({ packageData, admission, version, publishReport, validationReport: publicValidation }, write) : write()
}

export function rollbackPaperImportPublication(input) {
  const { db, paperAssetsDir, rollbackAuthority, paperId, versionName, expectedVersion } = input
  if (db.isTransaction) throw new Error('Paper import rollback requires a connection without an active transaction')
  if (rollbackAuthority) {
    assertRollbackReservation(rollbackAuthority, db.location('main'), paperAssetsDir, paperId, versionName, expectedVersion)
    return rollbackPaperImportWithLeader(input)
  }
  // Reject an invalid target before considering recovery of an older journal.
  if (!/^v[1-9]\d*$/.test(versionName)) throw new Error(`Invalid rollback version for ${paperId}`)
  requireRollbackTarget(db, paperId, versionName)
  const leader = acquireReviewCompatibilityLeader()
  if (!leader) throw rollbackRecoveryAmbiguous()
  try { return rollbackPaperImportWithLeader(input, leader.lease) }
  finally { leader.release() }
}

function requireRollbackTarget(db, paperId, versionName) {
  const target = db.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND version_name = ?').get(paperId, versionName)
  if (!target) {
    throw Object.assign(new Error(`Canonical rollback target is not published: ${paperId} ${versionName}`),
      { code: 'CANONICAL_PUBLICATION_ROLLBACK_TARGET_MISSING' })
  }
  return target
}

function markRollbackBeforeMutation(error) {
  if (!error.journalInstalled && !error.preserveRecoveryState
    && !['SLOT_CHANGED', 'ROLLBACK_EVIDENCE_AMBIGUOUS'].includes(error.code)) {
    error.rollbackBeforeMutation = true
  }
}

function readRollbackPreflight(action, canMark = true) {
  try { return action() }
  catch (error) {
    if (canMark) markRollbackBeforeMutation(error)
    throw error
  }
}

function rollbackPaperImportWithLeader({
  db,
  paperAssetsDir,
  paperId,
  versionName,
  expectedVersion = null,
  failurePoint = null,
  rollbackAuthority,
  onRetainedEvidence,
}, lease) {
  if (!/^v[1-9]\d*$/.test(versionName)) {
    throw new Error(`Invalid rollback version for ${paperId}`)
  }
  function assertRollbackVersions() {
    const currents = db.prepare('SELECT * FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').all(paperId)
    if (currents.length !== 1 || (expectedVersion && currents[0].version_name !== expectedVersion)) {
      throw Object.assign(new Error('Rollback current version differs from the expected version'), { code: 'CANONICAL_PUBLICATION_ROLLBACK_CURRENT_CONFLICT' })
    }
    const target = requireRollbackTarget(db, paperId, versionName)
    for (const [role, row] of [['CURRENT', currents[0]], ['TARGET', target]]) {
      if (row && Object.hasOwn(row, 'visibility') && row.visibility !== 'public') {
        throw Object.assign(new Error(`Rollback ${role.toLowerCase()} version is not public`), { code: `CANONICAL_PUBLICATION_ROLLBACK_${role}_NOT_PUBLIC` })
      }
    }
    return target
  }
  readRollbackPreflight(assertRollbackVersions)
  const preRecovery = recoverPaperImportWithJournalLock({ db, paperAssetsDir, paperId, rollbackAuthority }, { lease })
  const mayMarkBeforeMutation = !preRecovery?.recovered && !preRecovery?.finalized
  const prepared = readRollbackPreflight(() => {
    const row = assertRollbackVersions()
    const target = {
      paperId: row.paper_id,
      versionName: row.version_name,
      sourceAssetVersion: Number(row.source_asset_version),
      publicationDigest: row.publication_digest,
    }
    const store = createFileSystemCanonicalPublicationStore({
      rootDir: paperAssetsDir,
      db,
    })
    const targetConsumers = loadCanonicalOnlyConsumers({ ref: target, store })
    const targetReferences = readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(targetConsumers)[0] })
    readPublishedProducts({ db, paperAssetsDir, consumption: Object.values(targetConsumers)[0] })
    const targetVersionDir = path.join(paperAssetsDir, paperId, 'versions', versionName)
    assertPaperImportSourceReferences({ baseDir: targetVersionDir, packageData: targetReferences || {} })
    const targetPlanDigest = assertRollbackPaginationVersion({
      target,
      consumers: targetConsumers,
      baseDir: targetVersionDir,
    })
    const current = getCurrentCanonicalPublication(db, paperId)
    if (
      current
      && current.versionName === target.versionName
      && current.sourceAssetVersion === target.sourceAssetVersion
      && current.publicationDigest === target.publicationDigest
    ) {
      const latestDir = path.join(paperAssetsDir, paperId, 'latest')
      let latestRef = null
      try {
        latestRef = JSON.parse(
          readFileSync(
            path.join(latestDir, 'canonical-paper-publication-ref-v1.json'),
            'utf8',
          ),
        )
      } catch {
        // The mismatch below reports one stable fail-closed error.
      }
      if (
        !latestRef
        || latestRef.paperId !== target.paperId
        || latestRef.versionName !== target.versionName
        || latestRef.sourceAssetVersion !== target.sourceAssetVersion
        || latestRef.publicationDigest !== target.publicationDigest
      ) {
        const error = new Error('Canonical current and latest Publication references disagree')
        error.code = 'PUBLICATION_REF_DISAGREEMENT'
        throw error
      }
      let latestAssetVersion = null
      try {
        latestAssetVersion = Number(
          JSON.parse(readFileSync(path.join(latestDir, 'paper-asset.json'), 'utf8'))
            ?.paper?.assetVersion,
        )
      } catch {
        // The mismatch below reports one stable fail-closed error.
      }
      if (latestAssetVersion !== target.sourceAssetVersion) {
        const error = new Error('Canonical latest asset does not match the current Publication')
        error.code = 'PUBLICATION_REF_DISAGREEMENT'
        throw error
      }
      const latestPlanDigest = assertRollbackPaginationVersion({
        target,
        consumers: targetConsumers,
        baseDir: latestDir,
      })
      if (latestPlanDigest !== targetPlanDigest) {
        const error = new Error('Canonical version and latest pagination commitments disagree')
        error.code = 'PUBLICATION_REF_DISAGREEMENT'
        throw error
      }
      assertPaperImportSourceReferences({ baseDir: latestDir, packageData: targetReferences || {} })
      verifyPublishedOwnership(db, paperAssetsDir, paperId)
      return {
        status: 'idempotent',
        paperId,
        versionName,
        publicationDigest: target.publicationDigest,
        consumers: targetConsumers,
      }
    }
    return { target, store, targetConsumers, targetReferences, targetVersionDir, targetPlanDigest }
  }, mayMarkBeforeMutation)
  if (prepared.status === 'idempotent') return prepared
  const { target, store, targetConsumers, targetReferences, targetVersionDir, targetPlanDigest } = prepared

  let latestSwap = null
  let dbCommitted = false
  let transactionStarted = false
  let reservedObservation = null
  let cleanupWriterBackupRoot
  let writerTreeProof
  try {
    db.exec('BEGIN IMMEDIATE')
    transactionStarted = true
    assertNoOwnershipJournal(paperAssetsDir, paperId, null)
    if (rollbackAuthority) assertRollbackReservation(rollbackAuthority, db.location('main'), paperAssetsDir, paperId, versionName, expectedVersion)
    else assertUnreservedRollbackRecovery(lease)
    const ownershipBefore = beginOwnershipWrite(db)
    const retirements = captureOwnershipSelectorChange(db, paperAssetsDir, paperId, ownershipBefore)
    const checked = assertRollbackVersions()
    if (checked?.publication_digest !== target.publicationDigest || checked.source_asset_version !== target.sourceAssetVersion) {
      throw Object.assign(new Error('Rollback target identity changed'), { code: 'CANONICAL_PUBLICATION_ROLLBACK_TARGET_CONFLICT' })
    }
    const targetPackage = loadPublishedCompatibilityPackage(targetVersionDir)
    const currentRef = getCurrentCanonicalPublication(db, paperId)
    const currentDir = path.join(paperAssetsDir, paperId, 'versions', currentRef.versionName)
    const currentAsset = JSON.parse(readFileSync(path.join(currentDir, 'paper-asset.json'), 'utf8'))
    const targetIds = new Set(Object.values(targetPackage.paperAsset.content.groups).map(group => group.groupId))
    const removed = Object.values(currentAsset.content.groups).filter(group => !targetIds.has(group.groupId))
    if (removed.length) {
      throw Object.assign(new Error(`目标版本缺少当前题组：${removed.map(group => group.groupId).join('、')}`),
        { code: 'CANONICAL_PUBLICATION_ROLLBACK_GROUPS_REMOVED' })
    }
    upsertPaperAssetToDb(
      db,
      targetPackage,
      target.sourceAssetVersion,
      { recordAssetVersion: false, answerCorrections: targetReferences?.answerCorrections
        ?? readPublishedAnswerCorrections({ db, consumption: target }) },
    )
    selectCanonicalPublicationCurrent(db, target)
    latestSwap = swapPaperImportLatest({
      paperAssetsDir,
      paperId,
      versionDir: path.join(paperAssetsDir, paperId, 'versions', versionName),
      canonicalRef: target,
      previous: currentRef,
      deferCleanup: true,
      forceFailureAt: failurePoint,
      operation: 'rollback',
      onJournalReserved(observation, cleanupBackupRoot, proof) {
        reservedObservation = observation
        cleanupWriterBackupRoot = cleanupBackupRoot
        writerTreeProof = proof
      },
    })
    assertPaperImportSourceReferences({ baseDir: latestSwap.latestDir, packageData: targetReferences || {} })
    const latestPlanDigest = assertRollbackPaginationVersion({
      target,
      consumers: targetConsumers,
      baseDir: latestSwap.latestDir,
    })
    if (latestPlanDigest !== targetPlanDigest) {
      const error = new Error('Rollback latest pagination commitment differs from its version')
      error.code = 'PUBLICATION_REF_DISAGREEMENT'
      throw error
    }
    if (failurePoint === 'process-exit-after-latest-swap') {
      process.exit(88)
    }
    if (failurePoint === 'after-latest-before-commit') {
      throw new Error('Forced rollback failure after latest swap')
    }
    refreshPublishedOwnership(db, paperAssetsDir, paperId, ownershipBefore, retirements)
    db.exec('COMMIT')
    transactionStarted = false
    dbCommitted = true
    if (failurePoint === 'after-commit' || failurePoint === 'committed-reload') {
      const error = new Error('Forced committed rollback reload failure')
      error.code = 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE'
      throw error
    }
    const consumers = loadCanonicalOnlyConsumers({ ref: target, store })
    readSourceReferencePublication({ db, paperAssetsDir, consumption: Object.values(consumers)[0] })
    withPublicationJournalLock(db, paperAssetsDir, paperId, importOwnershipJournal, () => {
      assertPaperImportSourceReferences({ baseDir: latestSwap.latestDir, packageData: targetReferences || {} })
      verifyPublishedOwnership(db, paperAssetsDir, paperId)
      if (rollbackAuthority) assertRollbackReservation(rollbackAuthority, db.location('main'), paperAssetsDir, paperId, versionName, expectedVersion)
      else assertUnreservedRollbackRecovery(lease)
      try {
        commitPaperImportLatestSwap(latestSwap, rollbackAuthority ? (relative, proof) => retainedRollbackEvidence({
          db, paperAssetsDir, paperId, authority: rollbackAuthority,
          retainedPath: path.join(paperAssetsDir, paperId, relative), status: 'committed', proof,
          targetVersion: versionName, onRetainedEvidence,
        }) : null)
      } catch (cause) {
        if (cause.code === 'SLOT_CHANGED') throw cause
        throw rollbackRecoveryAmbiguous(cause)
      }
    })
    return {
      status: 'rolled_back',
      paperId,
      versionName,
      publicationDigest: target.publicationDigest,
      consumers,
    }
  } catch (error) {
    if (transactionStarted && db.isTransaction) db.exec('ROLLBACK')
    if (mayMarkBeforeMutation && !reservedObservation && !dbCommitted) markRollbackBeforeMutation(error)
    if (!dbCommitted && reservedObservation && !error.journalInstalled && !error.preserveRecoveryState) {
      try {
        recoverPaperImportWithJournalLock({ db, paperAssetsDir, paperId, rollbackAuthority, onRetainedEvidence },
          { lease, originalObservation: reservedObservation, writerTreeProof, cleanupWriterBackupRoot })
      } catch {
        // Preserve the original rollback failure.
      }
    }
    throw error
  }
}
