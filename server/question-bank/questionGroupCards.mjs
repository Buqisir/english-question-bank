// 题组卡片：从库和试卷文件拼出列表里每张卡的内容。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  publishedAssetPaths, paperHidden, publicationSourceRef, requestBankPublicationSnapshot, hasPublicationRequest,
} from '../paper-canonical/visibility.mjs'
import { readPublishedAnswerCorrections } from '../paper-import/sourceReferencePublication.mjs'
import { answerCorrectionsByQuestion, effectiveAnswer } from '../paper-import/answerCorrections.mjs'
import { immutablePublicationSourceForConsumption } from '../paper-canonical/publication.mjs'
import { canonicalOwnershipBinding } from '../paper-canonical/groupOwnership.mjs'
import { sqliteBatches } from '../paper-canonical/sqliteBatches.mjs'
import { canonicalPaperCatalogSteps } from '../search/canonicalPaperCatalog.mjs'
import { questionGroupOrderSql } from './questionGroupOrder.mjs'
import { displayPaperRegion, isImportNote, paperSourceLabel } from '../../shared/paperRegion.mjs'
import { displayGroupSummary } from '../../shared/groupSummaryPlaceholder.mjs'
import { paperAssetsDir } from '../config.mjs'
import {
  paperSurfaceAnalysisAvailability, getPaperSurfaceAnalysisAvailabilityByGroupId,
} from '../search/libraryStores.mjs'
import {
  normalizePaperAssetGroupType, getPaperAssetPrintReady, withQuestionGroupWorkset, getWorksetPrintReady,
} from './printReady.mjs'
import { getTopicLabelsForQuestionGroups } from './savedAnalysis.mjs'

export const groupTypeLabels = {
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

export const EMPTY_DRAFT_CONTEXT = { currentDraftPaperId: null, groupIds: new Set() }

function buildDraftButtonState(printReady, draftContext, groupId) {
  if (draftContext.groupIds.has(groupId)) return 'in_current_draft'
  if (!printReady.ok) return 'disabled'
  return 'add'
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

export function buildPaperAssetQuestionGroupCard(asset, group, paperSurfaceAnalysis, draftContext, options = {}) {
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

export function selectQuestionGroupCards(db, whereClause = '', params = [], draftContext = EMPTY_DRAFT_CONTEXT) {
  return withQuestionGroupWorkset(db, workset => readQuestionGroupCards(db, workset, whereClause, params, draftContext))
}

export function selectBoundedQuestionGroupCards(db, ids, draftContext = EMPTY_DRAFT_CONTEXT) {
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

export function projectQuestionGroupCards(db, workset, rows, draftContext, { scoped, paperAnalysis }) {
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
export function* questionGroupCardSteps(db, workset, whereClause, params, draftContext, paperAnalysis) {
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

export function drainSteps(steps) {
  for (;;) {
    const { done, value } = steps.next()
    if (done) return value
  }
}

export function attachCanonicalPaperAvailability(db, cards, draftContext = EMPTY_DRAFT_CONTEXT, includeAssetOnly = false, paperId = null, evidence = null) {
  return drainSteps(canonicalPaperAvailabilitySteps(db, cards, draftContext, includeAssetOnly, paperId, evidence))
}

export function* canonicalPaperAvailabilitySteps(db, cards, draftContext = EMPTY_DRAFT_CONTEXT, includeAssetOnly = false, paperId = null, evidence = null, paperAnalysis = null) {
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
