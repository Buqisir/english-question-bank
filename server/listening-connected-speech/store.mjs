// 听力连读标注的存储与读取（Spec v2「连读音频标注」；导题线程「把连读弱读自动标注接入导题」）。
// 照相似篇章向量和听力推荐标签的做法：导题机器离线算好，送审后按卷上传到侧库 <dir>/<paperId>.json，
// 不进审卷包、不动封存清单。绑定按句子：每句记原文摘要和第一遍起止时间，读时和当前已发布的
// listening-analysis-v1 逐句比对，对不上的句子整句不出标注（卷子返修改了原文或切点，旧标注不会错位）。
import { mergeLineWrappedMarks, mergeLineWrappedSentences } from '../../shared/listening-sentences/lineWraps.mjs'
import { listeningAnalysisForReading, stripPrintedMarkOffsets } from '../../shared/listening-sentences/printedQuestionMarks.mjs'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import { CONNECTED_SPEECH_SCHEMA, CONNECTED_SPEECH_TYPES } from '../../shared/listening-connected-speech/format.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const SEGMENT_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,127}$/
const SENTENCE_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,127}$/
const TEXT_SHA_PATTERN = /^[0-9a-f]{16}$/
const MAX_SENTENCES = 2000
const MAX_MARKS_PER_SENTENCE = 80
const TIME_TOLERANCE = 0.005

export class ConnectedSpeechError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

/** 和 scripts/connected-speech/rules.py text_sha 相同：原文 UTF-8 的 sha256 前 16 位。 */
export function sentenceTextSha(en) {
  return createHash('sha256').update(String(en), 'utf8').digest('hex').slice(0, 16)
}

const finite = value => typeof value === 'number' && Number.isFinite(value)

/** 校验上传文件，返回只含已知字段的规范化副本（只留 A 档标注）。 */
export function validateConnectedSpeech(document, expectedPaperId = null) {
  const fail = message => { throw new ConnectedSpeechError(`连读标注无效：${message}`) }
  if (!document || typeof document !== 'object' || Array.isArray(document)) fail('不是 JSON 对象')
  if (document.schemaVersion !== CONNECTED_SPEECH_SCHEMA) fail(`schemaVersion 应为 ${CONNECTED_SPEECH_SCHEMA}`)
  const { paperId, labelVersion, audioSha256 } = document
  if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)) fail('paperId 格式不对')
  if (expectedPaperId && paperId !== expectedPaperId) fail('paperId 与地址不一致')
  if (typeof labelVersion !== 'string' || !labelVersion || labelVersion.length > 64) fail('labelVersion 不对')
  if (typeof audioSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(audioSha256)) fail('audioSha256 不对')
  const segments = document.segments
  if (!segments || typeof segments !== 'object' || Array.isArray(segments)) fail('segments 应为对象')
  const cleanSegments = {}
  for (const [segmentId, segment] of Object.entries(segments)) {
    if (!SEGMENT_ID_PATTERN.test(segmentId)) fail(`段 ${segmentId} 不对`)
    if (!['us', 'uk', 'unknown'].includes(segment?.accent)) fail(`${segmentId} accent 不对`)
    cleanSegments[segmentId] = { accent: segment.accent }
  }
  const sentences = document.sentences
  if (!sentences || typeof sentences !== 'object' || Array.isArray(sentences)) fail('sentences 应为对象')
  const entries = Object.entries(sentences)
  if (!entries.length || entries.length > MAX_SENTENCES) fail('句数不对')
  const cleanSentences = {}
  for (const [sentenceId, sentence] of entries) {
    if (!SENTENCE_ID_PATTERN.test(sentenceId)) fail(`句 ${sentenceId} 不对`)
    if (!Object.hasOwn(cleanSegments, sentence?.segmentId)) fail(`${sentenceId} 的段不在 segments 里`)
    const binding = sentence.binding
    if (!TEXT_SHA_PATTERN.test(binding?.textSha256 || '') || !finite(binding.start) || !finite(binding.end) || binding.end <= binding.start) {
      fail(`${sentenceId} binding 不对`)
    }
    if (!Array.isArray(sentence.marks) || sentence.marks.length > MAX_MARKS_PER_SENTENCE) fail(`${sentenceId} marks 不对`)
    const marks = sentence.marks.map(mark => {
      if (!Object.hasOwn(CONNECTED_SPEECH_TYPES, mark?.type)) fail(`${sentenceId} 类型 ${mark?.type} 不认识`)
      if (!Number.isSafeInteger(mark.from) || !Number.isSafeInteger(mark.to) || mark.from < 0 || mark.to <= mark.from) fail(`${sentenceId} 标注位置不对`)
      if (typeof mark.heard !== 'string' || mark.heard.length > 64) fail(`${sentenceId} heard 不对`)
      const clean = { type: mark.type, from: mark.from, to: mark.to, heard: mark.heard }
      if (mark.at !== undefined) {
        if (!Array.isArray(mark.at) || mark.at.length !== 2 || !mark.at.every(finite) || mark.at[1] < mark.at[0]) fail(`${sentenceId} at 不对`)
        clean.at = [mark.at[0], mark.at[1]]
      }
      return clean
    })
    cleanSentences[sentenceId] = {
      segmentId: sentence.segmentId,
      binding: { textSha256: binding.textSha256, start: binding.start, end: binding.end },
      marks,
    }
  }
  return { schemaVersion: CONNECTED_SPEECH_SCHEMA, paperId, labelVersion, audioSha256, segments: cleanSegments, sentences: cleanSentences }
}

/**
 * 只留和当前讲评逐句对得上的标注。analysis 是已发布的 listening-analysis-v1。
 * 标注的偏移按读出时的句子给（折行合并、印着的题号去掉）；printedMarks：题号还留着的句子（獭獭词典索引存的是这种）。
 * 返回 { segments: { [segmentId]: { accent, sentences: { [sentenceId]: marks[] } } }, matched, dropped }
 */
export function bindToAnalysis(document, analysis, { segmentId = null, printedMarks = false } = {}) {
  const out = {}
  const shown = listeningAnalysisForReading(analysis)
  let matched = 0
  let dropped = 0
  const binds = (stored, id, sentence) => {
    const pass = sentence.passes?.[0]
    return Boolean(stored && stored.segmentId === id && pass
      && stored.binding.textSha256 === sentenceTextSha(sentence.en)
      && Math.abs(stored.binding.start - pass.start) <= TIME_TOLERANCE
      && Math.abs(stored.binding.end - pass.end) <= TIME_TOLERANCE
      && stored.marks.every(mark => mark.to <= String(sentence.en).length))
  }
  for (const [id, material] of Object.entries(analysis?.materials || {})) {
    if (segmentId && id !== segmentId) continue
    const sentences = material?.sentences || []
    // 讲评读出时合折行（BUB-478）。标注可能按存着的原句标，也可能按读出的合成句标（离线补标下载的是合成后的讲评）：两样都认。
    const mergedHeads = new Map()
    for (const merged of mergeLineWrappedSentences(material?.transcript, sentences) || []) {
      if (merged.mergedIds) mergedHeads.set(merged.id, merged)
    }
    // 原文里印着题号的句子（BUB-638），读出时去掉了题号：按去掉后的句子标的也认。
    const stripped = new Map(shown.materials[id] === material || printedMarks ? []
      : shown.materials[id].sentences?.map(sentence => [sentence.id, sentence]))
    const raw = {}
    const direct = {}
    const final = {}
    for (const sentence of sentences) {
      const stored = document.sentences[sentence.id]
      if (!stored) continue
      if (binds(stored, id, sentence)) {
        matched += 1
        raw[sentence.id] = stored.marks
      } else if (mergedHeads.has(sentence.id) && binds(stored, id, mergedHeads.get(sentence.id))) {
        matched += 1
        direct[sentence.id] = stored.marks
      } else if (stripped.has(sentence.id) && binds(stored, id, stripped.get(sentence.id))) {
        matched += 1
        final[sentence.id] = stored.marks
      } else dropped += 1
    }
    if (!Object.keys(raw).length && !Object.keys(direct).length && !Object.keys(final).length) continue
    // 按原句对上的标注跟着合折行挪到合成句上；按合成句标的原样用。
    const merged = { ...mergeLineWrappedMarks(material.transcript, sentences, raw), ...direct }
    const marks = printedMarks ? merged : { ...stripPrintedMarkOffsets(
      { ...material, sentences: mergeLineWrappedSentences(material.transcript, sentences) }, analysis.questions, merged), ...final }
    out[id] = { accent: document.segments[id]?.accent ?? 'unknown', sentences: marks }
  }
  return { segments: out, matched, dropped }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** @param {{ paperAssetsDir: string, dir: string, warn?: Function }} options */
export function createConnectedSpeechStore({ paperAssetsDir, dir, warn = console.warn }) {
  function writePaper(paperId, document) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new ConnectedSpeechError('paperId 格式不对')
    const normalized = validateConnectedSpeech(document, paperId)
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${paperId}.json`)
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`
    try {
      writeFileSync(temp, `${JSON.stringify(normalized)}\n`)
      renameSync(temp, file)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
    const marks = Object.values(normalized.sentences).reduce((sum, sentence) => sum + sentence.marks.length, 0)
    return { paperId, labelVersion: normalized.labelVersion, sentences: Object.keys(normalized.sentences).length, marks }
  }

  /** 当前请求能看到的那一版讲评 + 侧库标注；没有就 null。 */
  function readForPaper(paperId, { segmentId = null, printedMarks = false } = {}) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new ConnectedSpeechError('paperId 格式不对')
    const file = path.join(dir, `${paperId}.json`)
    if (!existsSync(file)) return null
    const paths = publishedAssetPaths(paperAssetsDir, paperId)
    if (!paths) return null
    const analysisPath = path.join(paths.baseDir, 'analyses', 'listening-analysis-v1.json')
    if (!existsSync(analysisPath)) return null
    const analysis = readJson(analysisPath)
    if (analysis.schemaVersion !== 'listening-analysis-v1' || analysis.paperId !== paperId) return null
    let document
    try {
      document = validateConnectedSpeech(readJson(file), paperId)
    } catch (error) {
      warn(`[connected-speech] 忽略 ${file}：${error.message}`)
      return null
    }
    const bound = bindToAnalysis(document, analysis, { segmentId, printedMarks })
    return { paperId, sourceAssetVersion: analysis.sourceAssetVersion ?? null, labelVersion: document.labelVersion, ...bound }
  }

  return { writePaper, readForPaper }
}
