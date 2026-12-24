/**
 * Restart cut ③ — teacher-version real analysis (paper-assets join).
 *
 * Reads reviewed per-question analysis JSON from app/public/paper-assets/
 * (reading-choice / cloze / grammar-fill / seven-choices) and degrades each
 * question's analysis object into a short Chinese explanation string for
 * print. This module never writes the DB — analysis stays a display-layer
 * join (ADR-0008): questions.explanation is not backfilled.
 *
 * writing / continuation groups are explicitly out of scope: they have no
 * per-question objective analysis file in this shape and are skipped.
 */

import path from 'node:path'
import { canonicalSourceConsumptionForGroup } from '../paper-canonical/consumerRuntime.mjs'
import { findOwningPaper } from '../figures/owningPaper.mjs'
import { boundPublicationPaths, readCommittedAssetJson, requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { figureEvidenceTexts } from '../../shared/analysis/figureEvidence.mjs'
import { writingAnalysisForReading } from '../../shared/writing/essayParagraphs.mjs'

const MAX_ANALYSIS_TEXT_LENGTH = 600

const ANALYSIS_FILE_BY_GROUP_TYPE = {
  reading: 'reading-choice-analysis-v1.json',
  cloze: 'cloze-analysis-v1.json',
  grammar_cloze: 'grammar-fill-analysis-v1.json',
  seven_choices: 'seven-choices-analysis-v1.json',
}

// groupType values that never carry an objective per-question analysis file
// under this join (writing tasks use a separate writing-analysis envelope
// that is out of scope for this cut).
const EXCLUDED_GROUP_TYPES = new Set(['writing', 'continuation', 'listening', 'other'])

function truncateAnalysisText(text) {
  const chars = Array.from(String(text || '').trim())
  if (chars.length <= MAX_ANALYSIS_TEXT_LENGTH) return chars.join('')
  return `${chars.slice(0, MAX_ANALYSIS_TEXT_LENGTH).join('')}……`
}

function findOwningPublication(root, groupId, reader) {
  if (!reader) return null
  return findOwningPaper(root, groupId, paperId => {
    const row = reader.assetPublication(paperId)
    const asset = row && readCommittedAssetJson(root, paperId, row, 'paper-asset.json')
    return asset?.content?.groups?.[groupId] ? { paperId, row } : null
  }, { reader })
}

// 一份随卷发布的文件（路径从版本目录算起）；同一份只读一次。
function readGroupFile({ paperAssetsDir, canonicalConsumption, reader = requestPublicationReader() }, groupId, relative, cache) {
  const source = canonicalSourceConsumptionForGroup(canonicalConsumption, groupId)
  const bound = source?.sourceAssetVersion != null || source?.selections?.some(selection => selection.groupIds?.includes(groupId))
  const owner = bound ? { paperId: source.paperId, row: boundPublicationPaths(paperAssetsDir, source, reader).row }
    : findOwningPublication(paperAssetsDir, groupId, reader)
  if (!owner) return null
  const key = JSON.stringify([owner.paperId, owner.row.version_name, relative])
  if (!cache.has(key)) cache.set(key, readCommittedAssetJson(paperAssetsDir, owner.paperId, owner.row, relative))
  return cache.get(key)
}

const readGroupAnalysis = (deps, groupId, fileName, cache) => readGroupFile(deps, groupId, path.join('analyses', fileName), cache)

function formatReadingText(entry) {
  if (!entry) return ''
  const parts = []
  if (entry.questionFocus) parts.push(String(entry.questionFocus).trim())
  const options = Array.isArray(entry.optionAnalysis) ? entry.optionAnalysis : []
  const correct = options.find((option) => option?.status === 'correct')
  if (correct) {
    const quotes = Array.isArray(correct.evidence)
      ? correct.evidence.map((item) => item?.quote).filter(Boolean)
      : []
    if (quotes.length > 0) {
      parts.push(`正答依据：${quotes.join('；')}`)
    }
    parts.push(...figureEvidenceTexts(correct.evidence).map(text => `见图：${text}`))
  }
  // r2-trap-audit: `suspension.level === 'row'` marks a machine-provable
  // dead trap struct (子结构坏死，无可用解释) — skip it here the same way
  // the panel shows nothing for it (宁缺勿假). `badge`-level suspension
  // only hides the type badge in the panel; the explanation text itself is
  // unaffected and still prints here.
  const traps = options
    .filter((option) => option?.status === 'wrong' && option?.trap?.explanation && option?.trap?.suspension?.level !== 'row')
    .map((option) => `${option.label}. ${option.trap.explanation}`)
  if (traps.length > 0) {
    parts.push(`干扰项：${traps.join('　')}`)
  }
  return parts.join('\n')
}

function formatClozeText(entry) {
  if (!entry) return ''
  const parts = []
  if (entry.correctFit?.reason) {
    parts.push(`正答依据：${entry.correctFit.reason}`)
  }
  const glosses = Array.isArray(entry.distractorGlosses) ? entry.distractorGlosses : []
  const distractorText = glosses
    .map((item) => (item?.optionLabel && item?.meaning ? `${item.optionLabel}. ${item.meaning}` : ''))
    .filter(Boolean)
  if (distractorText.length > 0) {
    parts.push(`干扰项：${distractorText.join('　')}`)
  }
  return parts.join('\n')
}

function formatGrammarFillText(entry) {
  if (!entry) return ''
  const parts = []
  if (entry.answer && entry.reason) {
    parts.push(`【${entry.answer}】${entry.reason}`)
  } else if (entry.reason) {
    parts.push(entry.reason)
  }
  return parts.join('\n')
}

function formatSevenChoicesText(entry) {
  if (!entry) return ''
  const parts = []
  const signals = Array.isArray(entry.mechanismSignals) ? entry.mechanismSignals : []
  const relations = signals.map((signal) => signal?.relation).filter(Boolean)
  if (relations.length > 0) {
    parts.push(`正答依据：${relations.join('；')}`)
  } else if (entry.optionFit?.fitSummary) {
    parts.push(`正答依据：${entry.optionFit.fitSummary}`)
  }
  const clues = Array.isArray(entry.topicClues) ? entry.topicClues.filter(Boolean) : []
  if (clues.length > 0) {
    parts.push(`话题线索：${clues.join('；')}`)
  }
  return parts.join('\n')
}

const FORMATTER_BY_GROUP_TYPE = {
  reading: formatReadingText,
  cloze: formatClozeText,
  grammar_cloze: formatGrammarFillText,
  seven_choices: formatSevenChoicesText,
}

/**
 * Build a questionId -> analysis text lookup for a set of export items.
 *
 * @param {Array<{ detail: { id: string, groupType: string, questions: Array<{ id: string }> } }>} items
 * @param {{ paperAssetsDir: string, canonicalConsumption?: object }} deps
 * @returns {Map<string, string>} questionId -> Chinese analysis text (may be empty map)
 */
export function loadGroupAnalysisTexts(items, deps) {
  const { paperAssetsDir } = deps
  const result = new Map()
  if (!Array.isArray(items) || items.length === 0) return result
  if (!paperAssetsDir) return result

  const bundleCache = new Map()

  for (const item of items) {
    const detail = item?.detail
    if (!detail) continue
    const groupType = String(detail.groupType || '')
    if (EXCLUDED_GROUP_TYPES.has(groupType)) continue
    const formatter = FORMATTER_BY_GROUP_TYPE[groupType]
    if (!formatter) continue

    const analysisFile = readGroupAnalysis(deps, detail.id, ANALYSIS_FILE_BY_GROUP_TYPE[groupType], bundleCache)
    if (!analysisFile) continue

    // reading / seven_choices key by `questions`; cloze / grammar_cloze key by `blanks`.
    const table = groupType === 'reading' || groupType === 'seven_choices'
      ? analysisFile.questions
      : analysisFile.blanks
    if (!table || typeof table !== 'object') continue

    for (const question of detail.questions || []) {
      const entry = table[question.id]
      if (!entry) continue
      const text = truncateAnalysisText(formatter(entry))
      if (text) result.set(question.id, text)
    }
  }

  return result
}

/**
 * Load source-authoritative writing samples for Teacher Print/PDF. Student
 * output never calls this join. The analysis sidecar owns the reviewed source
 * text shown by Screen, so Print/PDF consume that same value rather than
 * reconstructing it from source pages.
 */
export function loadGroupOfficialModelAnswers(items, deps) {
  const { paperAssetsDir } = deps
  const result = new Map()
  if (!Array.isArray(items) || items.length === 0 || !paperAssetsDir) return result
  const writingByAssetDir = new Map()
  for (const item of items) {
    const detail = item?.detail
    if (!detail || !['writing', 'continuation'].includes(String(detail.groupType || ''))) continue
    const groupId = detail.id
    // 和讲评页一样，范文按整段读（BUB-667）。
    const writing = writingAnalysisForReading(readGroupAnalysis(deps, groupId, 'writing-analysis-v1.json', writingByAssetDir),
      () => readGroupFile(deps, groupId, 'source-references-v1.json', writingByAssetDir))
    const officialModelAnswer = writing?.groups?.[groupId]?.writing?.officialModelAnswer
    if (typeof officialModelAnswer === 'string' && officialModelAnswer.trim()) {
      result.set(groupId, officialModelAnswer)
    }
  }
  return result
}
