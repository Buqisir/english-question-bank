// 听力「再练同类」：按卷存放离线标好的设问类型和错项陷阱，读时和已发布的听力讲评拼成一份候选材料表。
// 存放方式照相似篇章向量（server/search/similarVectors.mjs）：上传的文件放侧库 <labelsDir>/<paperId>.json，
// 以后导题时也可以随发布版本带一份 listening-rec-labels-v1.json；侧库优先。
// 标签按 sourceAssetVersion 绑定版本：卷子重发了新版本，旧标签整卷不用（选项字母可能变了），等重新上传。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import {
  LISTENING_REC_LABELS_FILE, LISTENING_REC_LABELS_SCHEMA, STEM_TYPES, TRAP_TYPES,
} from '../../shared/listening-rec/taxonomy.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const QUESTION_ID_PATTERN = /^question:listening:\d{1,3}$/
const OPTION_LABEL_PATTERN = /^[A-D]$/
const MAX_QUESTIONS = 40
const CACHE_MS = 10 * 60 * 1000

export class ListeningRecLabelsError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** 校验一卷的标签文件，返回只含已知字段的规范化副本。 */
export function validateListeningRecLabels(document, expectedPaperId = null) {
  const fail = message => { throw new ListeningRecLabelsError(`听力推荐标签无效：${message}`) }
  if (!document || typeof document !== 'object' || Array.isArray(document)) fail('不是 JSON 对象')
  if (document.schemaVersion !== LISTENING_REC_LABELS_SCHEMA) fail(`schemaVersion 应为 ${LISTENING_REC_LABELS_SCHEMA}`)
  const { paperId, sourceAssetVersion, labelVersion } = document
  if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)) fail('paperId 格式不对')
  if (expectedPaperId && paperId !== expectedPaperId) fail('paperId 与地址不一致')
  if (!Number.isSafeInteger(sourceAssetVersion) || sourceAssetVersion < 1) fail('sourceAssetVersion 应为正整数')
  if (typeof labelVersion !== 'string' || !labelVersion || labelVersion.length > 64) fail('labelVersion 不对')
  const questions = document.questions
  if (!questions || typeof questions !== 'object' || Array.isArray(questions)) fail('questions 应为对象')
  const entries = Object.entries(questions)
  if (entries.length === 0 || entries.length > MAX_QUESTIONS) fail('题数不对')
  const normalized = {}
  for (const [questionId, question] of entries) {
    if (!QUESTION_ID_PATTERN.test(questionId)) fail(`${questionId} 不是听力题`)
    if (typeof question?.groupId !== 'string' || !question.groupId.startsWith(`group:${paperId}:`)) fail(`${questionId} groupId 不属于这套卷`)
    if (!Object.hasOwn(STEM_TYPES, question.stemType)) fail(`${questionId} stemType 不认识`)
    const traps = question.traps ?? {}
    if (typeof traps !== 'object' || Array.isArray(traps)) fail(`${questionId} traps 应为对象`)
    const cleanTraps = {}
    for (const [label, trap] of Object.entries(traps)) {
      if (!OPTION_LABEL_PATTERN.test(label)) fail(`${questionId} 选项 ${label} 不对`)
      if (!Object.hasOwn(TRAP_TYPES, trap)) fail(`${questionId} 陷阱 ${trap} 不认识`)
      cleanTraps[label] = trap
    }
    normalized[questionId] = { groupId: question.groupId, stemType: question.stemType, traps: cleanTraps }
  }
  return { schemaVersion: LISTENING_REC_LABELS_SCHEMA, paperId, sourceAssetVersion, labelVersion, questions: normalized }
}

/** 同一段录音被不同卷重复收录时（真题、模拟卷常见），按原文认成一段。 */
export function transcriptKey(transcript) {
  const letters = String(transcript || '').toLowerCase()
    .replace(/^\s*text\s*\d+\b/, '')
    .replace(/\b(?:m|w|man|woman|[a-z]{1,10})\s*[:：]/g, ' ')
    .replace(/[^a-z]+/g, '')
  if (letters.length < 40) return null
  return createHash('sha256').update(letters.slice(0, 400)).digest('hex').slice(0, 24)
}

/** 第一遍播放的语速（词每秒）；没有句子时间就是 null。 */
export function speechRate(sentences) {
  let words = 0
  let seconds = 0
  for (const sentence of sentences || []) {
    const pass = sentence?.passes?.[0]
    if (!pass || !(pass.end > pass.start)) continue
    words += String(sentence.en || '').split(/\s+/).filter(Boolean).length
    seconds += pass.end - pass.start
  }
  return seconds > 0 && words > 0 ? words / seconds : null
}

function paperTitleOf(baseDir, paperId) {
  try {
    const asset = readJson(path.join(baseDir, 'paper-asset.json'))
    return asset.paper?.paperId === paperId && typeof asset.paper.title === 'string' ? asset.paper.title : null
  } catch {
    return null
  }
}

function materialsOf(analysis, labels, paperTitle) {
  const out = []
  for (const material of Object.values(analysis.materials || {})) {
    const questionIds = Array.isArray(material?.questionIds) ? material.questionIds : []
    const questions = questionIds.map(questionId => {
      const label = labels.questions[questionId]
      return label ? { questionId, groupId: label.groupId, stemType: label.stemType, traps: new Set(Object.values(label.traps)) } : null
    })
    if (!questions.length || questions.some(question => question === null)) continue
    if (new Set(questions.map(question => question.groupId)).size !== 1) continue
    out.push({
      paperId: labels.paperId,
      paperTitle,
      segmentId: material.segmentId,
      groupId: questions[0].groupId,
      questionIds: [...questionIds],
      topic: { themeGroup: material.topic?.themeGroup ?? null, subtopic: material.topic?.subtopic ?? null },
      rate: speechRate(material.sentences),
      transcriptKey: transcriptKey(material.transcript),
      questions,
    })
  }
  return out
}

/**
 * @param {{paperAssetsDir: string, labelsDir: string, warn?: Function, now?: () => number}} options
 * getSnapshot() → { materials, labels: Map<paperId, labels>, stats }
 */
export function createListeningRecLabelStore({ paperAssetsDir, labelsDir, warn = console.warn, now = Date.now }) {
  let cache = null

  function build() {
    const materials = []
    const labels = new Map()
    const stats = { papers: 0, labelled: 0, stale: 0, invalid: 0, materials: 0 }
    if (existsSync(paperAssetsDir)) {
      for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !PAPER_ID_PATTERN.test(entry.name)) continue
        const paths = publishedAssetPaths(paperAssetsDir, entry.name, { indexed: true })
        if (!paths) continue
        const analysisPath = path.join(paths.baseDir, 'analyses', 'listening-analysis-v1.json')
        if (!existsSync(analysisPath)) continue
        stats.papers += 1
        // 先看有没有标签，没有就不读讲评（大文件），免得每次重建白读一遍全库。
        const labelFiles = [path.join(labelsDir, `${entry.name}.json`), path.join(paths.baseDir, LISTENING_REC_LABELS_FILE)].filter(existsSync)
        if (!labelFiles.length) continue
        try {
          const analysis = readJson(analysisPath)
          if (analysis.schemaVersion !== 'listening-analysis-v1' || analysis.paperId !== entry.name) continue
          let found = null
          for (const file of labelFiles) {
            try {
              const doc = validateListeningRecLabels(readJson(file), entry.name)
              if (doc.sourceAssetVersion === analysis.sourceAssetVersion) { found = doc; break }
              stats.stale += 1
            } catch (error) {
              stats.invalid += 1
              warn(`[listening-rec] 忽略 ${file}：${error.message}`)
            }
          }
          if (!found) continue
          labels.set(entry.name, found)
          stats.labelled += 1
          materials.push(...materialsOf(analysis, found, paperTitleOf(paths.baseDir, entry.name)))
        } catch (error) {
          warn(`[listening-rec] 忽略 ${entry.name}：${error.message}`)
        }
      }
    }
    stats.materials = materials.length
    return { builtAt: now(), materials, labels, stats }
  }

  function getSnapshot() {
    if (!cache || now() - cache.builtAt > CACHE_MS) cache = build()
    return cache
  }

  function invalidate() {
    cache = null
  }

  /** 原子写入一卷上传的标签。卷子不必已发布。 */
  function writePaperLabels(paperId, document) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new ListeningRecLabelsError('paperId 格式不对')
    const normalized = validateListeningRecLabels(document, paperId)
    mkdirSync(labelsDir, { recursive: true })
    const file = path.join(labelsDir, `${paperId}.json`)
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`
    try {
      writeFileSync(temp, `${JSON.stringify(normalized)}\n`)
      renameSync(temp, file)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
    invalidate()
    return { paperId, questions: Object.keys(normalized.questions).length, sourceAssetVersion: normalized.sourceAssetVersion }
  }

  return { getSnapshot, invalidate, writePaperLabels }
}
