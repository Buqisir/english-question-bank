import { projectCanonicalConsumerGroup } from '../../shared/paper-canonical/consumerProjection.mjs'
import { immutablePublicationSourceForConsumption } from '../paper-canonical/publication.mjs'
import { listeningAnalysisForReading } from '../../shared/listening-sentences/printedQuestionMarks.mjs'
import { analysisWithEdges } from '../listening-edges/rule.mjs'
import { committedAssetPaths, readCommittedAssetJson, requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { answerCorrectionsByQuestion, effectiveAnswer } from '../paper-import/answerCorrections.mjs'
import { readPublishedAnswerCorrections } from '../paper-import/sourceReferencePublication.mjs'
import { optionFingerprint, questionFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { notebookError } from './store.mjs'

function readSource(load, reader, paperId, version = null) {
  const row = reader?.resolveReadablePublication(paperId, version)
  if (!row) return null
  try {
    const consumption = load({ paperId, consumerId: 'screen', version })
    const source = immutablePublicationSourceForConsumption(consumption)
    return source && row.version_name === source.versionName
      && row.source_asset_version === source.sourceAssetVersion
      && row.publication_digest === source.publicationDigest ? { row, consumption, source } : null
  } catch (error) {
    if (['PUBLICATION_NOT_FOUND', 'CANONICAL_CONSUMPTION_REJECTED'].includes(error.code)) return null
    throw error
  }
}

function publication({ versionName, sourceAssetVersion, publicationDigest }) {
  return { versionName, sourceAssetVersion, publicationDigest }
}

function matchesVersion(expected, source) {
  return expected.sourceAssetVersion === source.sourceAssetVersion
    && expected.publicationDigest === source.publicationDigest
}

function segmentAudio(audio, segment, questionNo, renditionStore) {
  const matching = audio?.segments?.filter(entry => entry.questionNumbers.includes(questionNo))
  if (matching?.length !== 1) return null
  const { segmentId, firstQuestionId, questionNumbers, startSeconds, endSeconds } = matching[0]
  if (segmentId !== segment.segmentId || firstQuestionId !== segment.questionIds[0]
    || questionNumbers.map(number => `question:listening:${number}`).join(',') !== segment.questionIds.join(',')
    || !Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)
    || startSeconds < 0 || startSeconds >= endSeconds || endSeconds > audio.durationSeconds) return null
  // 省流量音轨（F2）：开关打开且侧库有这份录音的 Opus 时多带 renditions，前端自己挑。
  const renditions = renditionStore?.decorate(audio)?.renditions
  return { url: audio.url, ...(renditions ? { renditions } : {}), segmentId, firstQuestionId, questionNumbers, startSeconds, endSeconds }
}

// BUB-554: the papers presenting these rows opens (current, and the stored version
// a row was saved from), as canonical prepare targets.
export function listeningNotebookRowTargets(rows) {
  return (rows ?? []).flatMap(row => typeof row?.paper_id === 'string'
    ? [{ paperId: row.paper_id, consumerId: 'screen' },
      ...(row.version_name ? [{ paperId: row.paper_id, consumerId: 'screen', version: row.version_name }] : [])]
    : [])
}

const contentOf = ({ stem, options }) => questionFingerprint({ family: 'listening', stem, options })
const sourceChanged = () => notebookError(409, 'LISTENING_NOTEBOOK_SOURCE_CHANGED', '试卷已更新，请刷新后重新选题。')

export function createListeningNotebookProjection({ loadCanonicalConsumption, paperAssetsDir, openDatabase, listeningRenditionStore = null, listeningEdges = null }) {
  const reader = requestPublicationReader()
  const papers = new Map()
  const archives = new Map()
  const earlierPapers = new Map()

  function current(paperId) {
    if (!papers.has(paperId)) {
      const paper = readSource(loadCanonicalConsumption, reader, paperId)
      if (paper) paper.groups = new Map()
      papers.set(paperId, paper)
    }
    return papers.get(paperId)
  }

  function canReadSnapshot(paperId, row) {
    const key = JSON.stringify([paperId, row.version_name])
    if (!archives.has(key)) {
      archives.set(key, readSource(loadCanonicalConsumption, reader, paperId, row.version_name))
    }
    const archived = archives.get(key)
    return archived && archived.source.sourceAssetVersion === row.source_asset_version
      && archived.source.publicationDigest === row.publication_digest
  }

  function questionFrom(paper, groupId, questionId) {
    const { consumption, source, groups } = paper
    if (!groups.has(groupId)) {
      const selection = consumption.selections.find(entry => entry.familyContractId === 'listening'
        && entry.mode === 'canonical' && entry.groupIds.includes(groupId))
      groups.set(groupId, selection ? projectCanonicalConsumerGroup({ consumption, groupId, familyContractId: 'listening' }) : null)
    }
    const group = groups.get(groupId)
    const selected = group?.questions.find(question => question.questionId === questionId)
    if (!selected) return null
    const { questionNo, stem } = selected
    const options = selected.options.map(({ optionId, label, text }) => ({ optionId, label, text }))
    const officialAnswer = source.officialListeningAnswers[questionId] ?? null
    if (officialAnswer && !options.some(option => option.label === officialAnswer)) {
      throw notebookError(409, 'LISTENING_NOTEBOOK_SOURCE_INVALID', '题目与官方答案不匹配，请刷新试卷。')
    }
    if (!paper.corrections) {
      const db = openDatabase()
      try {
        paper.corrections = answerCorrectionsByQuestion(readPublishedAnswerCorrections({ db, consumption }))
      } finally { db.close() }
    }
    const answer = effectiveAnswer(paper.corrections, questionId, source.answers[questionId] ?? null)
    const correction = paper.corrections.get(questionId)
    if ((correction && correction.officialAnswer !== officialAnswer)
      || (answer && !options.some(option => option.label === answer))) {
      throw notebookError(409, 'LISTENING_NOTEBOOK_SOURCE_INVALID', '题目与生效答案不匹配，请刷新试卷。')
    }
    const segment = group.segments.find(entry => entry.questionIds.includes(questionId))
    return { question: { questionId, questionNo, stem, options, officialAnswer, answer }, segment }
  }

  // 逐句的起止换成「从哪放到哪」（BUB-669）：存着的时间句末偏早。还没算好的卷照旧给存着的时间。
  function withPlayedEdges(analysis, paper) {
    const baseDir = edgesDir(paper)
    const edges = baseDir && listeningEdges.edgesOf(baseDir)
    return edges ? analysisWithEdges(analysis, edges, id => playedAudio(paper)?.segments?.find(entry => entry.segmentId === id)) : analysis
  }

  function edgesDir({ source, row }) {
    return listeningEdges?.enabled ? committedAssetPaths(paperAssetsDir, source.paperId, row, row.legacy || row.is_current === 1)?.baseDir : null
  }

  // 每段放到最后一个词念完（BUB-740）；consumption 本身不动，发布版本还按它核对。
  function playedAudio(paper) {
    if (!Object.hasOwn(paper, 'playedAudio')) {
      const { listeningAudio } = paper.consumption
      const baseDir = listeningAudio && edgesDir(paper)
      paper.playedAudio = baseDir ? listeningEdges.playedAudio(baseDir, listeningAudio) : listeningAudio
    }
    return paper.playedAudio
  }

  function segmentContent(paper, segment, question) {
    if (!segment) return { audio: null, transcript: null, material: null, analysis: null }
    const { source, row } = paper
    if (!Object.hasOwn(paper, 'analyses')) {
      const { paperId, sourceAssetVersion } = source
      const sidecar = readCommittedAssetJson(paperAssetsDir, paperId, row, 'analyses/listening-analysis-v1.json')
      paper.analyses = sidecar?.schemaVersion === 'listening-analysis-v1'
        && sidecar.paperId === paperId && sidecar.sourceAssetVersion === sourceAssetVersion
        ? withPlayedEdges(listeningAnalysisForReading(sidecar), paper) : null
    }
    const { segmentId, questionIds } = segment
    const material = paper.analyses?.materials?.[segmentId]
    const selectedMaterial = material?.segmentId === segmentId
      && Array.isArray(material.questionIds) && material.questionIds.join(',') === questionIds.join(',') ? material : null
    const entry = paper.analyses?.questions?.[question.questionId]
    const analysis = selectedMaterial && entry?.questionId === question.questionId && entry.segmentId === segmentId
      && entry.officialAnswer === question.answer ? entry : null
    return {
      audio: segmentAudio(playedAudio(paper), segment, question.questionNo, listeningRenditionStore),
      transcript: selectedMaterial?.transcript || source.listeningTranscripts[segmentId] || null,
      material: selectedMaterial,
      analysis,
    }
  }

  function selection({ paperId, groupId, questionId, ...requested }) {
    const paper = current(paperId)
    if (!paper) throw notebookError(404, 'LISTENING_NOTEBOOK_SOURCE_UNAVAILABLE', '找不到可读取的听力试卷。')
    if (!matchesVersion(requested, paper.source)) {
      throw sourceChanged()
    }
    const selected = questionFrom(paper, groupId, questionId)
    if (!selected) throw notebookError(400, 'LISTENING_NOTEBOOK_QUESTION_INVALID', '所选题目不属于这组听力题。')
    const { question, segment } = selected
    return {
      source: { paperId, groupId, questionId, ...publication(paper.source) },
      paperTitle: paper.source.paperTitle,
      question,
      ...segmentContent(paper, segment, question),
    }
  }

  /** 学生作答时用的那一版：现在读得到、和报上来的版本号和摘要都对得上才算。 */
  function earlier(paperId, { sourceAssetVersion, publicationDigest }) {
    const key = JSON.stringify([paperId, sourceAssetVersion, publicationDigest])
    if (!earlierPapers.has(key)) {
      const row = reader?.resolveReadableBinding(paperId, sourceAssetVersion, publicationDigest)
      const paper = row ? readSource(loadCanonicalConsumption, reader, paperId, row.version_name) : null
      earlierPapers.set(key, paper && { ...paper, groups: new Map() })
    }
    return earlierPapers.get(key)
  }

  /**
   * 记作答用（BUB-654）：断网时答的题，补发时卷子可能已经重新发布。题干和选项都没变就算现在这一版的同一道题，
   * 所选字母按选项文字换成现在的（选项可能换了次序）；题改过、没了，或那一版读不到，照旧回 409。
   */
  function attemptSelection(requested, choice) {
    const { paperId, groupId, questionId } = requested
    const paper = current(paperId)
    if (!paper || matchesVersion(requested, paper.source)) return { ...selection(requested), choice }
    const old = earlier(paperId, requested)
    const before = old && questionFrom(old, groupId, questionId)?.question
    const now = before && questionFrom(paper, groupId, questionId)?.question
    if (!now || contentOf(before) !== contentOf(now)) throw sourceChanged()
    const picked = before.options.find(option => option.label === choice)
    const same = picked && now.options.filter(option => optionFingerprint(option.text) === optionFingerprint(picked.text))
    return {
      ...selection({ paperId, groupId, questionId, ...publication(paper.source) }),
      choice: same ? (same.find(option => option.label === choice) ?? same[0]).label : choice,
    }
  }

  function present(row, selected = null) {
    const { id, position, added_at: addedAt, paper_id: paperId, group_id: groupId, question_id: questionId } = row
    const base = { id, position, addedAt, source: { paperId, groupId, questionId } }
    const unavailable = { ...base, availability: 'unavailable' }
    const paper = current(paperId)
    if (!paper) return unavailable
    try {
      if (!selected) {
        const existing = questionFrom(paper, groupId, questionId)
        if (existing) selected = { question: existing.question, ...segmentContent(paper, existing.segment, existing.question) }
      }
      if (selected) {
        const { question, audio, transcript, material, analysis } = selected
        return { ...base, availability: 'ready', publication: publication(paper.source),
          paperTitle: paper.source.paperTitle, question, audio, transcript, material, analysis }
      }
    } catch (error) {
      if (['CANONICAL_CONSUMPTION_REJECTED', 'SOURCE_REFERENCE_PUBLICATION_INVALID', 'LISTENING_NOTEBOOK_SOURCE_INVALID']
        .includes(error.code)) return unavailable
      throw error
    }
    if (!canReadSnapshot(paperId, row)) return unavailable
    const { question, paperTitle } = JSON.parse(row.snapshot_json)
    return {
      ...base,
      availability: 'changed',
      publication: { versionName: row.version_name, sourceAssetVersion: row.source_asset_version, publicationDigest: row.publication_digest },
      currentPublication: publication(paper.source),
      question,
      paperTitle,
      notice: '原题已变更，音频不可用',
    }
  }

  /** 当前发布版本里的一道题，形状同题本里可用的条目；「再练同类」用它把推荐的材料直接摆出来练。 */
  function presentCurrent({ paperId, groupId, questionId }) {
    const paper = current(paperId)
    if (!paper) return null
    try {
      const found = questionFrom(paper, groupId, questionId)
      if (!found) return null
      return {
        id: `rec:${paperId}:${questionId}`, position: 0, source: { paperId, groupId, questionId },
        availability: 'ready', publication: publication(paper.source), paperTitle: paper.source.paperTitle,
        question: found.question, ...segmentContent(paper, found.segment, found.question),
      }
    } catch (error) {
      if (['CANONICAL_CONSUMPTION_REJECTED', 'SOURCE_REFERENCE_PUBLICATION_INVALID', 'LISTENING_NOTEBOOK_SOURCE_INVALID']
        .includes(error.code)) return null
      throw error
    }
  }

  /** 当前发布版本的听力各段（段号、题组、题），听句填词听写单按段取材料用。 */
  function listeningSegments(paperId) {
    const paper = current(paperId)
    if (!paper) return null
    const segments = []
    try {
      for (const selection of paper.consumption.selections) {
        if (selection.familyContractId !== 'listening' || selection.mode !== 'canonical') continue
        for (const groupId of selection.groupIds) {
          const group = projectCanonicalConsumerGroup({ consumption: paper.consumption, groupId, familyContractId: 'listening' })
          for (const { segmentId, questionIds } of group?.segments ?? []) segments.push({ groupId, segmentId, questionIds })
        }
      }
    } catch (error) {
      if (error.code === 'CANONICAL_CONSUMPTION_REJECTED') return null
      throw error
    }
    return { paperTitle: paper.source.paperTitle, publication: publication(paper.source), visibility: paper.row.visibility ?? 'public', segments }
  }

  return {
    selection,
    attemptSelection,
    present,
    presentCurrent,
    listeningSegments,
    listeningAudio: paperId => { const paper = current(paperId); return paper ? playedAudio(paper) : undefined },
  }
}
