// Similar passages v3 (S3): stored vectors + read-time nearest neighbours.
// Spec「相似篇章 v3：向量召回 + 规则重排」(Owner 2026-12-07 「开做吧」), which
// replaces the 2026-07-15 decisions 零AI / 同话题硬门槛 / 分层制 in
// docs/cuts/similar-questions/program.md for passage-level similar only.
//
// No model runs here. Vectors are computed offline (scripts/similar/) and
// uploaded per paper. Each group vector is bound to the profile text it was
// computed from (profileHash); the loader rebuilds the profile from the
// published paragraph summaries + public search metadata and drops any vector
// whose hash no longer matches, so a stale or early file can only fall back
// to the rules engine, never show a wrong neighbour.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import {
  EMBEDDING_DIMENSIONS, EMBEDDING_VERSION, SIMILAR_PROFILE_FAMILIES, SIMILAR_VECTORS_FILE_NAME,
  SIMILAR_VECTORS_SCHEMA_VERSION, buildPaperProfiles,
} from '../../shared/similar/profile.mjs'
import { decodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'

export const SIMILARITY_FLOOR = 0.45
export const BAND_STRONG = 0.6
export const SLOT_SAME_BONUS = 0.04
export const SLOT_ADJACENT_BONUS = 0.02
export const REAL_EXAM_BONUS = 0.02
export const MMR_LAMBDA = 0.7
export const MMR_WINDOW = 50
// DB metadata is fetched only for the best candidates by raw similarity; the
// micro bonuses (≤ 0.06) cannot lift anything from below this window into the top 50.
export const META_WINDOW = 300

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/
const MAX_GROUPS_PER_PAPER = 200

export class SimilarVectorsError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'SimilarVectorsError'
    this.status = status
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function slotIndex(slot) {
  const letter = String(slot || '').trim().toUpperCase()
  return /^[A-Z]$/.test(letter) ? letter.charCodeAt(0) - 64 : null
}

/** Validates an uploaded similar-vectors-v1 document; returns the decoded groups. */
export function validateSimilarVectorsDocument(document, expectedPaperId = null) {
  const fail = message => { throw new SimilarVectorsError(`向量文件无效：${message}`) }
  if (!document || typeof document !== 'object' || Array.isArray(document)) fail('不是 JSON 对象')
  if (document.schemaVersion !== SIMILAR_VECTORS_SCHEMA_VERSION) fail(`schemaVersion 应为 ${SIMILAR_VECTORS_SCHEMA_VERSION}`)
  if (document.embeddingVersion !== EMBEDDING_VERSION) fail(`embeddingVersion 应为 ${EMBEDDING_VERSION}`)
  if (typeof document.paperId !== 'string' || !PAPER_ID_PATTERN.test(document.paperId)) fail('paperId 格式不对')
  if (expectedPaperId && document.paperId !== expectedPaperId) fail('paperId 与地址不一致')
  const groups = document.groups
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) fail('groups 应为对象')
  const entries = Object.entries(groups)
  if (entries.length > MAX_GROUPS_PER_PAPER) fail('组数过多')
  const decoded = new Map()
  for (const [groupId, group] of entries) {
    if (!groupId.startsWith(`group:${document.paperId}:`)) fail(`${groupId} 不属于这套卷`)
    if (!SIMILAR_PROFILE_FAMILIES.has(group?.family)) fail(`${groupId} family 不支持`)
    if (typeof group.profileHash !== 'string' || !HASH_PATTERN.test(group.profileHash)) fail(`${groupId} profileHash 格式不对`)
    if (group.textHash != null && (typeof group.textHash !== 'string' || !HASH_PATTERN.test(group.textHash))) fail(`${groupId} textHash 格式不对`)
    const vector = decodeFloat16Base64(group.vector, EMBEDDING_DIMENSIONS)
    if (!vector) fail(`${groupId} 向量维度不对`)
    let norm = 0
    for (const value of vector) {
      if (!Number.isFinite(value)) fail(`${groupId} 向量含非数字`)
      norm += value * value
    }
    if (Math.abs(Math.sqrt(norm) - 1) > 0.02) fail(`${groupId} 向量没有归一化`)
    decoded.set(groupId, { family: group.family, profileHash: group.profileHash, textHash: group.textHash || null, vector })
  }
  return decoded
}

function vectorDocumentCandidates(vectorsDir, baseDir, paperId) {
  // The side store wins over a file shipped inside the published version: it
  // is what the uploader last wrote. Both are checked against the profile.
  return [path.join(vectorsDir, `${paperId}.json`), path.join(baseDir, SIMILAR_VECTORS_FILE_NAME)]
}

/**
 * @param {{paperAssetsDir: string, vectorsDir: string, warn?: Function}} options
 * getSnapshot() → { generation, ids, rows, indexById, matrix, stats }
 */
export function createSimilarVectorStore({ paperAssetsDir, vectorsDir, warn = console.warn }) {
  let cache = null
  let generation = 0

  function build() {
    const ids = []
    const rows = []
    const vectors = []
    const stats = { papers: 0, papersWithVectors: 0, groups: 0, stale: 0, missing: 0, invalidFiles: 0 }
    if (!existsSync(paperAssetsDir)) return finish()
    for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !PAPER_ID_PATTERN.test(entry.name)) continue
      const paths = publishedAssetPaths(paperAssetsDir, entry.name, { indexed: true })
      if (!paths || !existsSync(paths.assetPath)) continue
      const { baseDir } = paths
      const summariesPath = path.join(baseDir, 'paragraph-summaries-v1.json')
      const metadataPath = path.join(baseDir, 'public-search-metadata-v1.json')
      if (!existsSync(summariesPath) || !existsSync(metadataPath)) continue
      stats.papers += 1
      try {
        const publicSearchMetadata = readJson(metadataPath)
        const paperId = String(publicSearchMetadata.paperId || entry.name)
        const profiles = buildPaperProfiles({ paragraphSummaries: readJson(summariesPath), publicSearchMetadata })
        if (profiles.size === 0) continue
        // Per group the first candidate whose profile still matches wins, so a
        // stale side-store entry does not hide a fresh one shipped in the version.
        const storedDocs = []
        for (const file of vectorDocumentCandidates(vectorsDir, baseDir, paperId)) {
          if (!existsSync(file)) continue
          try {
            storedDocs.push(validateSimilarVectorsDocument(readJson(file), paperId))
          } catch (error) {
            stats.invalidFiles += 1
            warn(`[similar-vectors] 忽略 ${file}：${error.message}`)
          }
        }
        const metadataByGroup = new Map((publicSearchMetadata.groups || []).map(group => [String(group.groupId), group]))
        let used = 0
        for (const [groupId, profile] of profiles) {
          const found = storedDocs.map(doc => doc.get(groupId)).filter(Boolean)
          const vector = found.find(item => item.profileHash === profile.profileHash)
          if (!vector) { stats[found.length ? 'stale' : 'missing'] += 1; continue }
          const metadata = metadataByGroup.get(groupId) || {}
          ids.push(groupId)
          rows.push({
            groupId, paperId, family: profile.family, textHash: vector.textHash,
            slot: profile.family === 'reading' ? slotIndex(metadata.metadata?.slot) : null,
          })
          vectors.push(vector.vector)
          used += 1
        }
        if (used) stats.papersWithVectors += 1
      } catch (error) {
        warn(`[similar-vectors] 忽略 ${entry.name}：${error.message}`)
      }
    }
    return finish()

    function finish() {
      const matrix = new Float32Array(ids.length * EMBEDDING_DIMENSIONS)
      vectors.forEach((vector, index) => matrix.set(vector, index * EMBEDDING_DIMENSIONS))
      stats.groups = ids.length
      generation += 1
      return { generation, ids, rows, indexById: new Map(ids.map((id, index) => [id, index])), matrix, stats }
    }
  }

  function getSnapshot() {
    if (cache === null) {
      cache = build()
      if (cache.stats.stale || cache.stats.invalidFiles) {
        warn(`[similar-vectors] 已加载 ${cache.stats.groups} 组；过期 ${cache.stats.stale}，缺失 ${cache.stats.missing}，坏文件 ${cache.stats.invalidFiles}`)
      }
    }
    return cache
  }

  function invalidate() {
    cache = null
  }

  /** Atomically stores one paper's uploaded vectors. Does not need the paper to be published yet. */
  function writePaperVectors(paperId, document) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new SimilarVectorsError('paperId 格式不对')
    const decoded = validateSimilarVectorsDocument(document, paperId)
    mkdirSync(vectorsDir, { recursive: true })
    const file = path.join(vectorsDir, `${paperId}.json`)
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`
    // Store only the validated fields, never extra keys from the request body.
    const normalized = {
      schemaVersion: document.schemaVersion,
      embeddingVersion: document.embeddingVersion,
      paperId: document.paperId,
      ...(document.model && typeof document.model === 'object' ? { model: {
        id: String(document.model.id ?? ''), dtype: String(document.model.dtype ?? ''),
        dimensions: Number(document.model.dimensions) || null, encoding: String(document.model.encoding ?? ''),
      } } : {}),
      groups: Object.fromEntries(Object.entries(document.groups).map(([groupId, group]) => [groupId, {
        family: group.family, profileHash: group.profileHash, textHash: group.textHash || null, vector: group.vector,
      }])),
    }
    try {
      writeFileSync(temp, `${JSON.stringify(normalized)}\n`)
      renameSync(temp, file)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
    invalidate()
    return { paperId, groups: decoded.size, embeddingVersion: document.embeddingVersion }
  }

  return { getSnapshot, invalidate, writePaperVectors }
}

function dot(matrix, a, b) {
  const offsetA = a * EMBEDDING_DIMENSIONS
  const offsetB = b * EMBEDDING_DIMENSIONS
  let sum = 0
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 1) sum += matrix[offsetA + i] * matrix[offsetB + i]
  return sum
}

export function similarityBand(similarity) {
  return similarity >= BAND_STRONG ? '很像' : '相近'
}

function slotTerm(seedSlot, candidateSlot) {
  if (seedSlot == null || candidateSlot == null) return { value: 0, reason: null }
  if (seedSlot === candidateSlot) {
    return { value: SLOT_SAME_BONUS, reason: { kind: 'position-slot', label: `同为${String.fromCharCode(64 + candidateSlot)}篇` } }
  }
  if (Math.abs(seedSlot - candidateSlot) === 1) {
    return { value: SLOT_ADJACENT_BONUS, reason: { kind: 'position-slot', label: '篇位相邻' } }
  }
  return { value: 0, reason: null }
}

function compareFinal(a, b) {
  if (b.final !== a.final) return b.final - a.final
  if (b.year !== a.year) return b.year - a.year
  return a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0
}

/**
 * Read-time ranking (Spec 第 5 节 steps 3–8). Pure apart from the callbacks.
 *
 * @param snapshot   from createSimilarVectorStore().getSnapshot()
 * @param seedGroupId
 * @param options.limit
 * @param options.exclude      Set of group ids already shown (换一批)
 * @param options.isEligible   (groupId) → boolean: published, indexed, not hidden
 * @param options.fetchMeta    (groupIds[]) → Map<groupId, {passageId, sourceType, year}>
 * @returns null when the seed has no usable vector (caller falls back to rules)
 */
export function rankByVector(snapshot, seedGroupId, { limit, exclude = new Set(), isEligible = () => true, fetchMeta = () => new Map() }) {
  const seedIndex = snapshot.indexById.get(seedGroupId)
  if (seedIndex == null) return null
  const seed = snapshot.rows[seedIndex]

  const scored = []
  for (let index = 0; index < snapshot.rows.length; index += 1) {
    const row = snapshot.rows[index]
    if (index === seedIndex || row.family !== seed.family || row.paperId === seed.paperId) continue
    if (exclude.has(row.groupId) || !isEligible(row.groupId)) continue
    if (seed.textHash && row.textHash === seed.textHash) continue
    const similarity = dot(snapshot.matrix, seedIndex, index)
    if (similarity < SIMILARITY_FLOOR) continue
    scored.push({ index, row, similarity })
  }
  scored.sort((a, b) => b.similarity - a.similarity || (a.row.groupId < b.row.groupId ? -1 : 1))
  const windowed = scored.slice(0, META_WINDOW)
  const meta = fetchMeta([seedGroupId, ...windowed.map(item => item.row.groupId)])
  const seedPassageId = meta.get(seedGroupId)?.passageId ?? null

  // textHash dedupe among candidates: keep 真题, then the newer year, then the more similar.
  const bestByText = new Map()
  const candidates = []
  for (const item of windowed) {
    const info = meta.get(item.row.groupId) || {}
    if (seedPassageId != null && info.passageId === seedPassageId) continue
    const candidate = {
      ...item,
      groupId: item.row.groupId,
      realExam: info.sourceType === 'real_exam',
      year: info.year ?? -Infinity,
    }
    if (!item.row.textHash) { candidates.push(candidate); continue }
    const current = bestByText.get(item.row.textHash)
    const better = !current
      || (candidate.realExam !== current.realExam ? candidate.realExam
        : candidate.year !== current.year ? candidate.year > current.year
          : candidate.similarity > current.similarity)
    if (better) bestByText.set(item.row.textHash, candidate)
  }
  candidates.push(...bestByText.values())

  for (const candidate of candidates) {
    const slot = seed.family === 'reading' ? slotTerm(seed.slot, candidate.row.slot) : { value: 0, reason: null }
    candidate.slotReason = slot.reason
    candidate.final = candidate.similarity + slot.value + (candidate.realExam ? REAL_EXAM_BONUS : 0)
  }
  candidates.sort(compareFinal)
  const totalInPool = candidates.length

  // MMR over the top window: avoid five passages about the same thing.
  const pool = candidates.slice(0, MMR_WINDOW)
  const picked = []
  while (picked.length < limit && pool.length) {
    let bestIndex = 0
    let bestValue = -Infinity
    for (let i = 0; i < pool.length; i += 1) {
      let redundancy = 0
      for (const chosen of picked) {
        const value = dot(snapshot.matrix, pool[i].index, chosen.index)
        if (value > redundancy) redundancy = value
      }
      const value = MMR_LAMBDA * pool[i].final - (1 - MMR_LAMBDA) * redundancy
      if (value > bestValue + 1e-12) { bestValue = value; bestIndex = i }
    }
    picked.push(pool.splice(bestIndex, 1)[0])
  }

  return {
    seed,
    totalInPool,
    results: picked.map(candidate => ({
      groupId: candidate.groupId,
      paperId: candidate.row.paperId,
      similarity: Math.round(candidate.similarity * 10000) / 10000,
      final: Math.round(candidate.final * 10000) / 10000,
      band: similarityBand(candidate.similarity),
      realExam: candidate.realExam,
      slotReason: candidate.slotReason,
    })),
  }
}
