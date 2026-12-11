// 听力话题向量（BUB-475）：侧库读写、校准值、待补清单和体检计数。
// 存法照相似篇章向量（server/search/similarVectors.mjs）：离线算好按卷上传，侧库
// <similar-vectors 根>/listening/<paperId>.json，按录音段 segmentId 存 {profileHash, vector}。
// 每条向量绑在算它的概要上（profileHash）：概要改了就作废、列入待补，排序退回旧规则，不会用错向量。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  EMBEDDING_DIMENSIONS, LISTENING_EMBEDDING_VERSION, LISTENING_VECTORS_SCHEMA_VERSION, isListeningSegmentId,
} from '../../shared/similar/listeningProfile.mjs'
import { decodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'

export const LISTENING_VECTOR_KIND = 'listening'
const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/
const MAX_MATERIALS_PER_PAPER = 60
export const LISTENING_PENDING_DEFAULT_LIMIT = 200

// 分数线跟向量版本走（方案第一节）：换模型、精度或画像都要在 30 段种子回放上重标，没有条目就全部退回规则。
// 只对 q8 向量 + 全库减均值的余弦成立。
// qwen3-0.6b-q8@listening-v1：2026-12-10 在 30 段种子 / 396 对双人盲评上标（余弦 → 平均分：0–0.1 0.22，
// 0.1–0.2 0.65，0.3–0.4 1.16，0.4–0.5 1.74；资料 search-vector-eval/listening/bub475/）。
//   topicLow / topicHigh  话题项 = (余弦 − low) / (high − low)，截到 0–1，乘原来的权重 1.5
//   distinct             挑出来的几段两两余弦到它就算太像（「彼此不太像」，替代「不能同小话题」）；
//                        0.45 会砍掉同场景的好候选，0.60 只防概要几乎相同的同一件事
//   strong               理由写「场景相近」的线（0.4–0.5 段 83% 被评「很像」）；小话题相同照旧写「同话题」
//   fallbackSimilarity   候选没有向量、和种子同小话题时按这个余弦折算（≈ 规则「同小话题」的平均分），其余记 0
export const LISTENING_VECTOR_CALIBRATIONS = Object.freeze({
  'qwen3-0.6b-q8@listening-v1': Object.freeze({
    ranker: 'listening-centered-v1', centered: true,
    topicLow: 0.10, topicHigh: 0.45, distinct: 0.60, strong: 0.40, fallbackSimilarity: 0.15,
  }),
})

export function listeningCalibrationFor(embeddingVersion) {
  return LISTENING_VECTOR_CALIBRATIONS[embeddingVersion] || null
}

export class ListeningVectorsError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'ListeningVectorsError'
    this.status = status
  }
}

/** 校验一卷上传的 listening-vectors-v1，返回 Map<segmentId, {profileHash, vector}>。 */
export function validateListeningVectorsDocument(document, expectedPaperId = null) {
  const fail = message => { throw new ListeningVectorsError(`听力向量文件无效：${message}`) }
  if (!document || typeof document !== 'object' || Array.isArray(document)) fail('不是 JSON 对象')
  if (document.schemaVersion !== LISTENING_VECTORS_SCHEMA_VERSION) fail(`schemaVersion 应为 ${LISTENING_VECTORS_SCHEMA_VERSION}`)
  if (document.embeddingVersion !== LISTENING_EMBEDDING_VERSION) fail(`embeddingVersion 应为 ${LISTENING_EMBEDDING_VERSION}`)
  if (typeof document.paperId !== 'string' || !PAPER_ID_PATTERN.test(document.paperId)) fail('paperId 格式不对')
  if (expectedPaperId && document.paperId !== expectedPaperId) fail('paperId 与地址不一致')
  const materials = document.materials
  if (!materials || typeof materials !== 'object' || Array.isArray(materials)) fail('materials 应为对象')
  const entries = Object.entries(materials)
  if (entries.length > MAX_MATERIALS_PER_PAPER) fail('材料数过多')
  const decoded = new Map()
  for (const [segmentId, item] of entries) {
    if (!isListeningSegmentId(segmentId)) fail(`${segmentId} 不是录音段编号`)
    if (typeof item?.profileHash !== 'string' || !HASH_PATTERN.test(item.profileHash)) fail(`${segmentId} profileHash 格式不对`)
    const vector = decodeFloat16Base64(item.vector, EMBEDDING_DIMENSIONS)
    if (!vector) fail(`${segmentId} 向量维度不对`)
    let norm = 0
    for (const value of vector) {
      if (!Number.isFinite(value)) fail(`${segmentId} 向量含非数字`)
      norm += value * value
    }
    if (Math.abs(Math.sqrt(norm) - 1) > 0.02) fail(`${segmentId} 向量没有归一化`)
    decoded.set(segmentId, { profileHash: item.profileHash, vector })
  }
  return decoded
}

export function listeningVectorsFile(dir, paperId) {
  return path.join(dir, `${paperId}.json`)
}

/** 读一卷侧库；没有或坏了返回 null（坏文件交给 warn）。 */
export function readListeningVectors(dir, paperId, warn = () => {}) {
  const file = listeningVectorsFile(dir, paperId)
  if (!existsSync(file)) return null
  try {
    return validateListeningVectorsDocument(JSON.parse(readFileSync(file, 'utf8')), paperId)
  } catch (error) {
    warn(`[listening-vectors] 忽略 ${file}：${error.message}`)
    return { invalid: true }
  }
}

/**
 * 原子写入一卷上传的向量。merge：保留这次没提到的段（只补待补的段）。卷子不必已发布。
 * 只存校验过的字段，不存请求里多余的键。
 */
/**
 * @param options.merge     和已存的合并（这次上传的段覆盖旧的）
 * @param options.segments  这卷当前的录音段编号（Set）：合并时丢掉已经不在卷里的旧段，返修换了编号不会越攒越多。
 */
export function writeListeningVectors(dir, paperId, uploaded, { merge = false, segments = null } = {}) {
  if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new ListeningVectorsError('paperId 格式不对')
  validateListeningVectorsDocument(uploaded, paperId)
  mkdirSync(dir, { recursive: true })
  const file = listeningVectorsFile(dir, paperId)
  let materials = uploaded.materials
  let merged = false
  if (merge && existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8'))
      validateListeningVectorsDocument(stored, paperId)
      const kept = Object.entries(stored.materials).filter(([segmentId]) => !segments || segments.has(segmentId))
      materials = { ...Object.fromEntries(kept), ...uploaded.materials }
      merged = true
    } catch {
      // 旧文件坏了或是别的向量版本：整份换成这次上传的，不混用。
    }
  }
  const normalized = {
    schemaVersion: LISTENING_VECTORS_SCHEMA_VERSION,
    embeddingVersion: uploaded.embeddingVersion,
    paperId,
    ...(uploaded.model && typeof uploaded.model === 'object' ? { model: {
      id: String(uploaded.model.id ?? ''), dtype: String(uploaded.model.dtype ?? ''),
      dimensions: Number(uploaded.model.dimensions) || null, encoding: String(uploaded.model.encoding ?? ''),
    } } : {}),
    materials: Object.fromEntries(Object.entries(materials)
      .map(([segmentId, item]) => [segmentId, { profileHash: item.profileHash, vector: item.vector }])),
  }
  const decoded = validateListeningVectorsDocument(normalized, paperId)
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(temp, `${JSON.stringify(normalized)}\n`)
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
  return { paperId, kind: LISTENING_VECTOR_KIND, materials: decoded.size,
    uploadedMaterials: Object.keys(uploaded.materials).length, merged, embeddingVersion: LISTENING_EMBEDDING_VERSION }
}

/** 待补清单（同 GET /api/similar-vectors/pending 的格式；groupId 一栏放录音段编号）。 */
export function listPendingListeningVectors(snapshot, { paperId = null, limit = LISTENING_PENDING_DEFAULT_LIMIT } = {}) {
  if (paperId != null && !PAPER_ID_PATTERN.test(String(paperId))) throw new ListeningVectorsError('paperId 格式不对')
  const all = (snapshot?.vectors?.pending || []).filter(item => paperId == null || item.paperId === paperId)
  const items = paperId == null ? all.slice(0, limit) : all
  return {
    kind: LISTENING_VECTOR_KIND,
    embeddingVersion: LISTENING_EMBEDDING_VERSION,
    total: all.length,
    papers: new Set(all.map(item => item.paperId)).size,
    items: items.map(({ paperId: id, segmentId, reason, profileText, profileHash }) => ({
      paperId: id, groupId: segmentId, segmentId, family: 'listening', reason, profileText, profileHash, textHash: null,
    })),
  }
}

/** 每日体检的计数（不含编号和文字）。 */
export function listeningVectorHealthCounts(snapshot) {
  const stats = snapshot?.vectors?.stats || {}
  return {
    kind: LISTENING_VECTOR_KIND,
    papers: stats.papers ?? 0,
    papersWithVectors: stats.papersWithVectors ?? 0,
    groups: (stats.fresh ?? 0) + (stats.stale ?? 0) + (stats.missing ?? 0),
    fresh: stats.fresh ?? 0,
    stale: stats.stale ?? 0,
    missing: stats.missing ?? 0,
    papersPending: stats.papersPending ?? 0,
    invalidFiles: stats.invalidFiles ?? 0,
    // 段数，不是卷数：没有中文概要、算不了向量的听力段。
    materialsWithoutSummary: stats.materialsWithoutSummary ?? 0,
    orphanFiles: 0,
  }
}
