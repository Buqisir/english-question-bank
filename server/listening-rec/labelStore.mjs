// 听力「再练同类」：已发布的听力讲评 + 当前版本的题目（现算设问类型）+ 离线标好的陷阱，拼成一份候选材料表。
// 存放方式照相似篇章向量（server/search/similarVectors.mjs）：侧库 <labelsDir>/v2/<paperId>.json。
// 标签 v2 按内容指纹绑定（shared/listening-rec/recLabels.mjs）：卷子返修重发后，题干和选项没变的题照样用旧标签。
// 设问类型不存，读卷时按当前题干规则现算（stemType.mjs），新卷不等标签就能进推荐。
// 旧的 v1（按 sourceAssetVersion + 选项字母，<labelsDir>/<paperId>.json 或版本内文件）仍能读：版本和当前发布版一致时，
// 快照构建里按当时的选项文字一次性转成 v2 写回侧库（v1 原文件保留，确认 v2 生效后再清）。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hasPublicationRequest, publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import {
  LISTENING_REC_LABELS_FILE, LISTENING_REC_LABELS_SCHEMA, STEM_TYPES, TRAP_TYPES,
} from '../../shared/listening-rec/taxonomy.mjs'
import {
  LISTENING_REC_LABELS_V2_SCHEMA, RecLabelsError, containsPhrase, mergeRecLabelsV2, validateRecLabelsV2,
} from '../../shared/listening-rec/recLabels.mjs'
import { STEM_TYPE_RULE_VERSION, classifyStemType } from '../../shared/listening-rec/stemType.mjs'
import { optionFingerprint, questionFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { LISTENING_EMBEDDING_VERSION, listeningProfileHash, listeningProfileText } from '../../shared/similar/listeningProfile.mjs'
import { runSliced, syncLibraryScan } from '../search/libraryScan.mjs'
import { prepareVectorMatrixSteps } from '../search/similarVectors.mjs'
import { listeningCalibrationFor, listeningVectorsFile, readListeningVectors, writeListeningVectors } from './listeningVectors.mjs'
import { recordingClusterSteps, recordingShingles } from './recordings.mjs'
import { materialKey } from './rank.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const QUESTION_ID_PATTERN = /^question:listening:\d{1,3}$/
const OPTION_LABEL_PATTERN = /^[A-D]$/
const MAX_QUESTIONS = 40
const CACHE_MS = 10 * 60 * 1000

export { RecLabelsError as ListeningRecLabelsError }

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** 校验一卷的标签文件，返回只含已知字段的规范化副本。 */
export function validateListeningRecLabels(document, expectedPaperId = null) {
  const fail = message => { throw new RecLabelsError(`听力推荐标签无效：${message}`) }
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

/**
 * 短对话 / 长对话 / 独白（BUB-648「找题」）。2026-12-23 数过生产 323 套卷、3,230 段：
 * 每套都是 5 段一题的短对话 + 5 段多题的材料，所以短对话看题数，不看题号。
 * 多题的看几个人说：两人以上是长对话，一人是独白。独白多半不标说话人（最后一段 194/323 没标），
 * 所以没标的，最后一段算独白；别的段有问句算长对话，没有问句算独白。
 */
export function materialLength(material, { last = false } = {}) {
  if (material.questionIds.length === 1) return 'short'
  const transcript = String(material.transcript ?? '')
  const speakers = new Set((material.sentences ?? []).map(sentence => sentence?.speaker?.trim()).filter(Boolean))
  if (!speakers.size) for (const [, name] of transcript.matchAll(/(?:^|\s)([MW]\d?|Speaker \d)\s*[:：]/g)) speakers.add(name)
  if (speakers.size) return speakers.size > 1 ? 'long' : 'talk'
  return last || !transcript.includes('?') ? 'talk' : 'long'
}

function paperTitleOf(baseDir, paperId) {
  try {
    const asset = readJson(path.join(baseDir, 'paper-asset.json'))
    return asset.paper?.paperId === paperId && typeof asset.paper.title === 'string' ? asset.paper.title : null
  } catch {
    return null
  }
}

const nodeText = nodes => (Array.isArray(nodes) ? nodes : []).map(node => (typeof node?.text === 'string' ? node.text : '')).join('')

/**
 * 当前发布版本里每道听力题的题干、选项文字和指纹（读 canonical-question-groups，不走整卷消费校验：这里只用文字）。
 * @returns Map<questionId, {groupId, stem, options: [{label, text, fingerprint}], fingerprint, stemType}>
 */
export function listeningQuestionIndex(groupsDocument, paperId) {
  const index = new Map()
  const groups = Array.isArray(groupsDocument) ? groupsDocument : groupsDocument?.groups
  for (const group of Array.isArray(groups) ? groups : []) {
    const variant = group?.variant
    if (variant?.family !== 'listening' || group.identity?.paperId !== paperId) continue
    const groupId = `group:${paperId}:${String(group.identity.groupId).split(':').at(-1)}`
    const sets = new Map((variant.choiceOwnership?.sets ?? []).map(set => [set.questionId, set.options ?? []]))
    for (const question of variant.questions ?? []) {
      if (!QUESTION_ID_PATTERN.test(question?.questionId || '')) continue
      const options = (sets.get(question.questionId) ?? []).map(option => ({ label: option.label, text: nodeText(option.content) }))
      if (options.length < 2 || options.some(option => !OPTION_LABEL_PATTERN.test(option.label || '') || !option.text.trim())) continue
      const stem = nodeText(question.stem)
      for (const option of options) option.fingerprint = optionFingerprint(option.text)
      index.set(question.questionId, {
        groupId, stem, options,
        fingerprint: questionFingerprint({ family: 'listening', stem, options: options.map(option => option.text) }),
        stemType: classifyStemType(stem),
      })
    }
  }
  return index
}

/** v1（按字母）→ v2（按指纹），用当前版本的选项文字。v1 的设问类型不带过去：现算。 */
export function convertV1Labels(v1, index) {
  const questions = {}
  for (const [questionId, label] of Object.entries(v1.questions)) {
    const current = index.get(questionId)
    if (!current) continue
    const traps = {}
    for (const [letter, trap] of Object.entries(label.traps)) {
      const option = current.options.find(entry => entry.label === letter)
      if (option?.fingerprint) traps[option.fingerprint] = trap
    }
    questions[current.fingerprint] = { traps, evidence: [] }
  }
  if (!Object.keys(questions).length) return null
  return validateRecLabelsV2({
    schemaVersion: LISTENING_REC_LABELS_V2_SCHEMA, paperId: v1.paperId, labelVersion: `${v1.labelVersion}@v1-migrated`.slice(0, 64),
    fingerprintVersion: 1, questions,
  })
}

/** 按指纹把标签落到当前版本的题上；陷阱换回当前的选项字母，证据词组对不上原文或正确选项就不用。 */
function questionLabels(analysis, index, byFingerprint) {
  const transcripts = new Map()
  for (const material of Object.values(analysis.materials || {})) {
    for (const questionId of material?.questionIds ?? []) transcripts.set(questionId, String(material.transcript || ''))
  }
  const questions = {}
  let trapped = 0
  let dropped = 0
  for (const [questionId, current] of index) {
    const label = byFingerprint.get(current.fingerprint)
    const traps = {}
    for (const option of current.options) {
      const trap = label?.traps[option.fingerprint]
      if (trap) traps[option.label] = trap
    }
    const answer = analysis.questions?.[questionId]?.officialAnswer
    const answerText = current.options.find(option => option.label === answer)?.text
    const evidence = (label?.evidence ?? []).filter(pair => {
      const ok = answerText && containsPhrase(transcripts.get(questionId), pair.heard) && containsPhrase(answerText, pair.option)
      if (!ok) dropped += 1
      return ok
    })
    if (Object.keys(traps).length) trapped += 1
    questions[questionId] = { groupId: current.groupId, stemType: current.stemType, traps, evidence, fingerprint: current.fingerprint }
  }
  return { questions, trapped, dropped }
}

function* materialSteps(analysis, labels, paperTitle) {
  const out = []
  const firstNo = material => Number(String(material?.questionIds?.[0] ?? '').split(':').at(-1)) || 0
  const lastNo = Math.max(0, ...Object.values(analysis.materials || {}).map(firstNo))
  for (const material of Object.values(analysis.materials || {})) {
    const questionIds = Array.isArray(material?.questionIds) ? material.questionIds : []
    const questions = questionIds.map(questionId => {
      const label = labels.questions[questionId]
      return label ? { questionId, groupId: label.groupId, stemType: label.stemType, traps: new Set(Object.values(label.traps)) } : null
    })
    if (!questions.length || questions.some(question => question === null)) continue
    if (new Set(questions.map(question => question.groupId)).size !== 1) continue
    yield `${labels.paperId}:material`
    out.push({
      paperId: labels.paperId,
      paperTitle,
      segmentId: material.segmentId,
      groupId: questions[0].groupId,
      questionIds: [...questionIds],
      topic: { themeGroup: material.topic?.themeGroup ?? null, subtopic: material.topic?.subtopic ?? null },
      length: materialLength(material, { last: firstNo(material) === lastNo }),
      rate: speechRate(material.sentences),
      transcriptKey: transcriptKey(material.transcript),
      // 录音簇键在整库快照里算（recordingClusters），这里先留原文片段。
      recordingKey: null,
      shingles: recordingShingles(material.transcript),
      profileText: listeningProfileText(material),
      questions,
    })
  }
  return out
}

function signature(file) {
  try {
    const stat = statSync(file)
    return `${stat.size}:${stat.mtimeMs}`
  } catch {
    return '-'
  }
}

function writeJsonAtomic(file, document) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(temp, `${JSON.stringify(document)}\n`)
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/**
 * @param {{paperAssetsDir: string, labelsDir: string, warn?: Function, now?: () => number}} options
 * getSnapshot() → { materials, labels: Map<paperId, labels>, byFingerprint: Map<题目指纹, {stemType, traps: Map<选项指纹, 陷阱>, evidence}>, stats }
 *   labels = { paperId, sourceAssetVersion, labelVersion, questions }；labels.questions[questionId] = { groupId, stemType, traps: {当前字母: 陷阱}, evidence, fingerprint }
 */
export function createListeningRecLabelStore({
  paperAssetsDir, labelsDir, vectorsDir = null, warn = console.warn, now = Date.now, runWithReader = null, sliceMs = 8,
}) {
  let cache = null
  // BUB-506：首建要读全部已发布听力卷的讲评和题目（生产约 320 卷、读盘近 100 MB、CPU 2.3 s），
  // 以前在第一个 my-space/overview 请求里同步建，主线程卡 3.6 s。现在启动后在后台读者里分片建（warm），
  // 过期后先照用旧快照、后台重建；只有一份快照都没有时才在请求里同步建（兜底）。
  let epoch = 0
  let inflight = null
  let lastBuild = null
  // 每卷按文件签名缓存：文件没变就不重读讲评和题目（快照每 10 分钟重建一次）。
  const papers = new Map()
  const v2Dir = path.join(labelsDir, 'v2')
  const v2File = paperId => path.join(v2Dir, `${paperId}.json`)

  function readValid(file, validate, paperId, stats) {
    if (!existsSync(file)) return null
    try {
      return validate(readJson(file), paperId)
    } catch (error) {
      stats.invalid += 1
      warn(`[listening-rec] 忽略 ${file}：${error.message}`)
      return null
    }
  }

  // One paper in steps (BUB-650): right after a publish, with its files cold and the heap partly swapped out, reading
  // and indexing a paper in one go held the main thread 333–539 ms. Reading, parsing and each material are their own step.
  function* paperSteps(paperId, baseDir, files) {
    const stats = { migrated: 0, stale: 0, invalid: 0 }
    const analysisText = readFileSync(files.analysis, 'utf8')
    yield `${paperId}:read-analysis`
    const analysis = JSON.parse(analysisText)
    yield `${paperId}:parse-analysis`
    if (analysis.schemaVersion !== 'listening-analysis-v1' || analysis.paperId !== paperId) return { stats }
    const groupsText = readFileSync(files.groups, 'utf8')
    yield `${paperId}:read-groups`
    const groups = JSON.parse(groupsText)
    yield `${paperId}:parse-groups`
    const index = listeningQuestionIndex(groups, paperId)
    if (!index.size) return { stats }
    yield `${paperId}:questions`
    const version = analysis.sourceAssetVersion
    // 优先级从低到高：侧库 v1、版本内 v1、侧库 v2（同一题后者覆盖前者）。侧库 v1 迁移写出的 v2 就是它自己的转换结果，
    // 所以迁移后侧库 v1 的内容会排在版本内 v1 之上（两份并存的情况只出现在旧的回填数据里）。
    const byFingerprint = new Map()
    const apply = document => {
      for (const [fingerprint, label] of Object.entries(document?.questions ?? {})) {
        // 空条目（什么都没标）不盖掉别处来的标签。
        if (!Object.keys(label.traps).length && !label.evidence.length && byFingerprint.has(fingerprint)) continue
        byFingerprint.set(fingerprint, label)
      }
    }
    let v2 = readValid(files.v2, validateRecLabelsV2, paperId, stats)
    const sources = []
    for (const file of [files.v1, files.inVersion]) {
      const v1 = readValid(file, validateListeningRecLabels, paperId, stats)
      if (!v1) continue
      if (v1.sourceAssetVersion !== version) { stats.stale += 1; continue }
      const converted = convertV1Labels(v1, index)
      apply(converted)
      if (converted) sources.push(v1.labelVersion)
      // 一次性迁移：侧库 v1 和当前版本一致、还没有 v2 时写一份 v2（幂等；失败只记日志，读取照用内存里的转换结果）。
      if (file === files.v1 && converted && !v2) {
        try {
          writeJsonAtomic(files.v2, converted)
          v2 = converted
          stats.v2Signature = signature(files.v2)
          stats.migrated += 1
        } catch (error) {
          warn(`[listening-rec] ${paperId} 旧标签转 v2 写回失败：${error.message}`)
        }
      }
    }
    apply(v2)
    yield `${paperId}:labels`
    if (v2) sources.push(v2.labelVersion)
    // 上传的 v2 一题都对不上当前题目：多半是导题时算指纹用的题干和发布出来的不一样，记下来查。
    const current = new Set([...index.values()].map(entry => entry.fingerprint))
    const unmatched = Boolean(v2 && !Object.keys(v2.questions).some(fingerprint => current.has(fingerprint)))
    const { questions, trapped, dropped } = questionLabels(analysis, index, byFingerprint)
    // labelVersion：设问规则版本 + 用到的标签来源版本；派生状态拿它判断要不要重算。
    const labelVersion = `${STEM_TYPE_RULE_VERSION};${[...new Set(sources)].join(',')}`
    const labels = { paperId, sourceAssetVersion: version, labelVersion, questions }
    yield `${paperId}:question-labels`
    const paperTitle = paperTitleOf(baseDir, paperId)
    yield `${paperId}:title`
    const materials = yield* materialSteps(analysis, labels, paperTitle)
    yield `${paperId}:materials`
    return {
      stats,
      labels,
      unmatched,
      trapped,
      droppedEvidence: dropped,
      materials,
      vectors: paperVectors(paperId, materials, files.vectors),
      fingerprints: [...index.values()].map(entry => [entry.fingerprint, byFingerprint.get(entry.fingerprint), entry.stemType]),
    }
  }

  /** 每段材料的话题向量：侧库里和当前概要对得上的才用，其余列入待补（过期 / 缺失）。 */
  function paperVectors(paperId, materials, file) {
    const result = { byKey: new Map(), pending: [], fresh: 0, stale: 0, missing: 0, withoutSummary: 0, invalid: 0 }
    if (!file) return result
    const stored = readListeningVectors(path.dirname(file), paperId, warn)
    if (stored?.invalid) result.invalid = 1
    for (const material of materials) {
      if (!material.profileText) { result.withoutSummary += 1; continue }
      const profileHash = listeningProfileHash(material.profileText)
      const found = stored?.invalid ? null : stored?.get(material.segmentId)
      if (found?.profileHash === profileHash) {
        result.byKey.set(material.segmentId, found.vector)
        result.fresh += 1
        continue
      }
      const reason = found ? 'stale' : 'missing'
      result[reason] += 1
      result.pending.push({ paperId, segmentId: material.segmentId, reason, profileText: material.profileText, profileHash })
    }
    return result
  }

  function build() {
    const steps = buildSteps()
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }

  function* buildSteps() {
    const materials = []
    const labels = new Map()
    const byFingerprint = new Map()
    const stats = {
      stemTypeRule: STEM_TYPE_RULE_VERSION, papers: 0, indexed: 0, labelled: 0, migrated: 0, stale: 0, invalid: 0,
      droppedEvidence: 0, materials: 0, withoutTraps: [], unmatchedV2: [],
    }
    const seen = new Set()
    const vectorStats = {
      papers: 0, papersWithVectors: 0, papersPending: 0, fresh: 0, stale: 0, missing: 0, materialsWithoutSummary: 0, invalidFiles: 0,
    }
    const vectorRows = []
    const pending = []
    if (existsSync(paperAssetsDir)) {
      for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !PAPER_ID_PATTERN.test(entry.name)) continue
        const paths = publishedAssetPaths(paperAssetsDir, entry.name, { indexed: true })
        if (!paths) continue
        const files = {
          analysis: path.join(paths.baseDir, 'analyses', 'listening-analysis-v1.json'),
          groups: path.join(paths.baseDir, 'canonical', 'canonical-question-groups-v1.json'),
          inVersion: path.join(paths.baseDir, LISTENING_REC_LABELS_FILE),
          v1: path.join(labelsDir, `${entry.name}.json`),
          v2: v2File(entry.name),
          // 听力话题向量侧库也进签名：PUT 之后这一卷重读。
          vectors: vectorsDir ? listeningVectorsFile(vectorsDir, entry.name) : null,
        }
        if (!existsSync(files.analysis) || !existsSync(files.groups)) continue
        stats.papers += 1
        seen.add(entry.name)
        // Signed before reading: a file written between two steps then differs, and the paper is read again next time.
        const signatures = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, signature(file)]))
        const keyOf = signed => [paths.baseDir, ...Object.values(signed)].join('|')
        const key = keyOf(signatures)
        let built = papers.get(entry.name)
        if (built?.key !== key) {
          try {
            built = { key, value: yield* paperSteps(entry.name, paths.baseDir, files) }
            // 刚写回的 v2 改了签名，下次按新签名记。
            const { v2Signature } = built.value.stats
            if (v2Signature) built.key = keyOf({ ...signatures, v2: v2Signature })
          } catch (error) {
            warn(`[listening-rec] 忽略 ${entry.name}：${error.message}`)
            built = { key, value: { stats: { migrated: 0, stale: 0, invalid: 1 } } }
          }
          papers.set(entry.name, built)
          stats.migrated += built.value.stats.migrated
        }
        yield entry.name
        const value = built.value
        stats.stale += value.stats.stale
        stats.invalid += value.stats.invalid
        if (!value.labels) continue
        stats.indexed += 1
        stats.droppedEvidence += value.droppedEvidence
        if (value.unmatched) stats.unmatchedV2.push(entry.name)
        if (value.trapped) stats.labelled += 1
        else stats.withoutTraps.push(entry.name)
        labels.set(entry.name, value.labels)
        materials.push(...value.materials)
        if (value.vectors && vectorsDir) {
          const v = value.vectors
          vectorStats.papers += 1
          if (v.fresh) vectorStats.papersWithVectors += 1
          if (v.pending.length) vectorStats.papersPending += 1
          vectorStats.fresh += v.fresh
          vectorStats.stale += v.stale
          vectorStats.missing += v.missing
          vectorStats.materialsWithoutSummary += v.withoutSummary
          vectorStats.invalidFiles += v.invalid
          pending.push(...v.pending)
          for (const material of value.materials) {
            const vector = v.byKey.get(material.segmentId)
            if (vector) vectorRows.push([materialKey(material.paperId, material.segmentId), vector])
          }
        }
        for (const [fingerprint, label, stemType] of value.fingerprints) {
          byFingerprint.set(fingerprint, {
            stemType,
            traps: new Map(Object.entries(label?.traps ?? {})),
            evidence: label?.evidence ?? [],
          })
        }
      }
    }
    for (const paperId of papers.keys()) if (!seen.has(paperId)) papers.delete(paperId)
    stats.materials = materials.length
    // 同一段录音跨卷收录：按原文片段包含度归簇（簇键是簇里第一段的 paperId|segmentId）。
    const clusters = yield* recordingClusterSteps(materials.map(material => material.shingles))
    const recordingKeys = new Map(materials.map((material, index) => [
      materialKey(material.paperId, material.segmentId),
      clusters[index] == null ? null : materialKey(materials[clusters[index]].paperId, materials[clusters[index]].segmentId),
    ]))
    const calibration = listeningCalibrationFor(LISTENING_EMBEDDING_VERSION)
    // 减均值用听力全库自己的均值（和篇章分开）；分片做，后台建时不长时间占住主线程。
    const matrix = yield* prepareVectorMatrixSteps(vectorRows.map(([, vector]) => vector), calibration)
    return { builtAt: now(), materials, labels, byFingerprint, stats, recordingKeys, vectors: vectorSnapshot(vectorRows, pending, vectorStats, calibration, matrix) }
  }

  function vectorSnapshot(rows, pending, stats, calibration, matrix) {
    return {
      embeddingVersion: LISTENING_EMBEDDING_VERSION,
      calibration,
      matrix,
      indexByKey: new Map(rows.map(([key], index) => [key, index])),
      pending,
      stats,
    }
  }

  let warnedNoReader = false
  function getSnapshot() {
    if (cache && now() - cache.builtAt > CACHE_MS && runWithReader) {
      warm()
      return cache
    }
    if (cache && now() - cache.builtAt <= CACHE_MS) return cache
    const snapshot = syncLibraryScan('listening-rec', build)
    // 生产卷目录只有 versions/<v>/，当前版本要从发布记录查：没有发布读者时只看得到旧布局，
    // 这样建出来的快照不完整，不缓存（同相似篇章向量）。
    if (!hasPublicationRequest()) {
      if (!warnedNoReader) {
        warnedNoReader = true
        warn('[listening-rec] 没有发布记录读者，这次快照不缓存（只认旧的 latest/ 布局）')
      }
      return snapshot
    }
    cache = snapshot
    return cache
  }

  const buildSliced = isStale => runSliced(buildSteps(), {
    task: 'listening-rec', sliceMs, isStale, report: stats => { lastBuild = stats },
  })

  /** 后台建（启动预热、过期重建）：在 runWithReader 自开的读者里分片，建好再换；途中有写入就重建最新的。 */
  function warm() {
    if (!runWithReader) return Promise.resolve(null)
    inflight ??= (async () => {
      // 途中又失效就接着重建最新的，同时只有一份在建（没变的卷不重读）。连发几份卷时原来会各起一次整库重建（BUB-632）。
      for (;;) {
        const started = epoch
        let snapshot
        try {
          snapshot = await runWithReader(() => buildSliced(() => started !== epoch))
        } catch (error) {
          // 出错的是旧的一轮，途中又来了新的：等着的人要的是新的，接着建。
          if (started !== epoch) {
            warn(`[listening-rec] 后台建快照失败，途中有新的写入，接着重建：${error?.message || error}`)
            continue
          }
          throw error
        }
        if (!snapshot || started !== epoch) continue
        cache = snapshot
        return cache
      }
    })().catch(error => {
      warn(`[listening-rec] 后台建快照失败：${error?.message || error}`)
      return null
    }).finally(() => { inflight = null })
    return inflight
  }

  /** 请求之外（每日体检）要快照：新鲜的缓存直接用，否则在 runWithReader 里后台分片建。没有它就不建。 */
  async function buildInBackground() {
    if (cache && now() - cache.builtAt <= CACHE_MS) return cache
    return warm()
  }

  function invalidate() {
    epoch += 1
    cache = null
  }

  /** 发布之后：旧快照先照用，后台分片重建再换（不让下一个学生请求同步建整库）。 */
  function refresh() {
    if (!runWithReader) { invalidate(); return Promise.resolve(null) }
    epoch += 1
    return warm()
  }

  /** 原子写入一卷上传的听力话题向量（merge 只补这次提到的段）。 */
  function writeVectors(paperId, document, { merge = false } = {}) {
    if (!vectorsDir) throw Object.assign(new Error('听力话题向量存储未启用'), { status: 503 })
    // 当前卷的段编号取自上次建好的这一卷（没建过就不裁，只合并）。
    const materials = papers.get(paperId)?.value?.materials
    const segments = materials ? new Set(materials.map(material => material.segmentId)) : null
    const result = writeListeningVectors(vectorsDir, paperId, document, { merge, segments })
    invalidate()
    return result
  }

  /** 原子写入一卷上传的标签（v1 按版本、只给 Owner 离线回填；v2 按指纹，导题上传，和已有 v2 按题合并）。卷子不必已发布。 */
  function writePaperLabels(paperId, document) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new RecLabelsError('paperId 格式不对')
    if (document?.schemaVersion === LISTENING_REC_LABELS_V2_SCHEMA) {
      const normalized = validateRecLabelsV2(document, paperId)
      let previous = null
      try { previous = existsSync(v2File(paperId)) ? validateRecLabelsV2(readJson(v2File(paperId)), paperId) : null } catch { previous = null }
      const merged = mergeRecLabelsV2(previous, normalized)
      writeJsonAtomic(v2File(paperId), merged)
      invalidate()
      return { paperId, schemaVersion: LISTENING_REC_LABELS_V2_SCHEMA, questions: Object.keys(normalized.questions).length,
        stored: Object.keys(merged.questions).length, labelVersion: merged.labelVersion }
    }
    const normalized = validateListeningRecLabels(document, paperId)
    writeJsonAtomic(path.join(labelsDir, `${paperId}.json`), normalized)
    invalidate()
    return { paperId, questions: Object.keys(normalized.questions).length, sourceAssetVersion: normalized.sourceAssetVersion }
  }

  // One paper, for the import done sheet (BUB-626): which of its current questions carry a label.
  function readPaperLabels(paperId) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new RecLabelsError('paperId 格式不对')
    const paths = publishedAssetPaths(paperAssetsDir, paperId)
    const groups = paths && path.join(paths.baseDir, 'canonical', 'canonical-question-groups-v1.json')
    if (!groups || !existsSync(groups)) throw new RecLabelsError('这卷还没发布', 404)
    const stored = existsSync(v2File(paperId)) ? validateRecLabelsV2(readJson(v2File(paperId)), paperId).questions : {}
    const has = ({ fingerprint }) => {
      const label = stored[fingerprint]
      return Boolean(label && (Object.keys(label.traps).length || label.evidence.length))
    }
    const index = [...listeningQuestionIndex(readJson(groups), paperId)]
    return { paperId, questions: index.length, stored: Object.keys(stored).length,
      missing: index.filter(([, entry]) => !has(entry)).map(([questionId, { fingerprint }]) => ({ questionId, fingerprint })) }
  }

  // 请求进门前等它建好（libraryScan.mjs awaitLibraryIndexes）。没有后台读者（测试、脚本）时没有这一项。
  const libraryIndex = runWithReader ? { isWarm: () => cache !== null, build: () => warm().then(snapshot => { if (!snapshot) throw new Error('build failed') }), task: 'listening-rec' } : null

  return { readPaperLabels, buildInBackground, getSnapshot, invalidate, libraryIndex, refresh, writePaperLabels, writeVectors, warm, lastBuild: () => lastBuild }
}
