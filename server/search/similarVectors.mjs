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
import { runSliced, syncLibraryScan } from './libraryScan.mjs'
import { hasPublicationRequest, publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import {
  EMBEDDING_DIMENSIONS, EMBEDDING_VERSION, SIMILAR_PROFILE_FAMILIES, SIMILAR_VECTORS_FILE_NAME,
  SIMILAR_VECTORS_SCHEMA_VERSION, blockTreeText, buildPaperProfiles, textHash,
} from '../../shared/similar/profile.mjs'
import { decodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'

// Ranking parameters belong to one vector space: a new model, dtype or profile
// moves every cosine, so each EMBEDDING_VERSION carries its own calibrated set
// and a version without an entry falls back to the rules engine (Plan「检索、
// 相似篇章与听力推荐算法完善方案」第二节第一步, Owner 2026-12-10 同意).
//
// THESE NUMBERS HOLD ONLY FOR q8 VECTORS + LIBRARY-MEAN CENTRING. A new vector
// version must be re-calibrated on the 60-seed replay before it gets an entry.
//
// qwen3-0.6b-q8@profile-v1 — calibrated 2026-12-10/11 on 60 seeds × 1018 pairs
// judged by two blind reviewers, on mean-centred cosine:
//   floor 0.16      below it a candidate is not shown, even if fewer than 5 remain
//   strong 0.40     「很像」: 52% of pairs above it were judged 很像 (raw cosine
//                   needed 0.60 for only 34%)
//   realExamBonus   0.01 keeps 真题 slightly ahead (top-5 share 12% → 13%); 0.02
//                   cost 0.013 of top-5 score on centred cosines
//   mmrLambda 0.9   relevance weight; 0.7 and 0.85 lowered the top-5 score
// No position-slot bonus: A篇 is not more like A篇, and it lowered the score.
// `ranker` goes into the shadow/feedback log so old and new rankings can be told apart.
export const VECTOR_CALIBRATIONS = Object.freeze({
  'qwen3-0.6b-q8@profile-v1': Object.freeze({
    ranker: 'centered-v1', centered: true, floor: 0.16, strong: 0.40, realExamBonus: 0.01, mmrLambda: 0.9,
  }),
})
export const MMR_WINDOW = 50
// DB metadata is fetched only for the best candidates by similarity; the 真题
// bonus (≤ 0.02) cannot lift anything from below this window into the top 50.
export const META_WINDOW = 300

export function calibrationFor(embeddingVersion) {
  return VECTOR_CALIBRATIONS[embeddingVersion] || null
}

/**
 * Packs unit vectors into one row-major matrix. With a centred calibration the
 * library mean is subtracted and rows re-normalised first, which removes the
 * direction every profile shares (same instruction, same 话题/体裁 phrasing)
 * and spreads the cosines out (raw cosines sit in 0.45–0.85 for almost every pair).
 */
export function prepareVectorMatrix(vectors, calibration) {
  const steps = prepareVectorMatrixSteps(vectors, calibration)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** 同 prepareVectorMatrix，每 256 行让出一次（相似篇章和听力的快照在后台分片建时用）。 */
export function* prepareVectorMatrixSteps(vectors, calibration) {
  // Not zeroed on purpose (BUB-712): zeroing about 12 MB of reused heap brings all of it back from swap in one step
  // (up to 0.46 s in production). Every row is written below, 256 to a step.
  const matrix = new Float32Array(Buffer.allocUnsafeSlow(vectors.length * EMBEDDING_DIMENSIONS * 4).buffer)
  for (let row = 0; row < vectors.length; row += 1) {
    if (row > 0 && row % 256 === 0) yield `matrix:copy:${row}`
    if (vectors[row].length !== EMBEDDING_DIMENSIONS) throw new Error(`vector ${row} has ${vectors[row].length} dimensions`)
    matrix.set(vectors[row], row * EMBEDDING_DIMENSIONS)
  }
  if (!calibration?.centered || vectors.length < 2) return matrix
  const mean = new Float64Array(EMBEDDING_DIMENSIONS)
  for (let row = 0; row < vectors.length; row += 1) {
    if (row % 256 === 0) yield `matrix:mean:${row}`
    const offset = row * EMBEDDING_DIMENSIONS
    for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 1) mean[i] += matrix[offset + i]
  }
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 1) mean[i] /= vectors.length
  for (let row = 0; row < vectors.length; row += 1) {
    if (row % 256 === 0) yield `matrix:centre:${row}`
    const offset = row * EMBEDDING_DIMENSIONS
    let norm = 0
    for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 1) {
      const value = matrix[offset + i] - mean[i]
      matrix[offset + i] = value
      norm += value * value
    }
    norm = Math.sqrt(norm) || 1
    for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 1) matrix[offset + i] /= norm
  }
  return matrix
}

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/
const MAX_GROUPS_PER_PAPER = 200
const CANONICAL_GROUPS_FILE = 'canonical/canonical-question-groups-v1.json'

// Vector kinds that share the 「待补 → 算 → PUT → 监控」 loop (BUB-384, Plan 第二节第 2 项).
// listening (BUB-475) lives in server/listening-rec/listeningVectors.mjs; listPendingVectors here
// serves passages only, the routes pick the store by kind.
export const VECTOR_KINDS = Object.freeze(['passage', 'listening'])
export const PENDING_DEFAULT_LIMIT = 200

/** English text hash for one group of a published version, for near-duplicate dedupe. */
function canonicalTextHashes(baseDir) {
  const file = path.join(baseDir, CANONICAL_GROUPS_FILE)
  if (!existsSync(file)) return new Map()
  try {
    return new Map((readJson(file).groups || [])
      .map(group => [String(group.identity?.groupId || ''), textHash(blockTreeText(group.content))]))
  } catch {
    return new Map()
  }
}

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

// Uploads and publications come one paper at a time (≥ 3 s apart in a batch),
// so the rebuild waits for 30 s of quiet: a batch rebuilds once at its end.
// A similar request in between still builds on demand.
export const REWARM_QUIET_MS = 30_000
// Longest stretch the background snapshot build holds the event loop before yielding.
export const BUILD_SLICE_MS = 8

/**
 * @param {{paperAssetsDir: string, vectorsDir: string, warn?: Function,
 *          runWithReader?: Function, autoWarm?: boolean, rewarmQuietMs?: number, buildSliceMs?: number}} options
 *   runWithReader(fn): runs fn inside its own publication-reader context (staff
 *   actor, own read-only DB, closed afterwards). Background builds need it:
 *   the current version of a paper is the DB's publication record, and
 *   production paper directories hold only versions/<v>/, no latest/.
 *   autoWarm: rebuild in the background after uploads (false when the engine
 *   is `rules` and nothing reads the snapshot); rewarmQuietMs: quiet spell.
 * getSnapshot() → { generation, embeddingVersion, calibration, ids, rows, indexById, matrix, stats }
 *   Built inside the caller's publication request and cached; with no request
 *   context it is built but NOT cached (old layouts only would be visible, so an
 *   empty or partial snapshot must never stick).
 */
export function createSimilarVectorStore({
  paperAssetsDir, vectorsDir, warn = console.warn, runWithReader = null, autoWarm = true, rewarmQuietMs = REWARM_QUIET_MS,
  buildSliceMs = BUILD_SLICE_MS,
}) {
  let cache = null
  let generation = 0

  // One paper per step, so the background build can yield between papers (BUB-477: a
  // whole rebuild on one tick stalled the API 0.5–1.2 s after every publish and start).
  function* buildSteps() {
    const ids = []
    const rows = []
    const vectors = []
    const stats = {
      papers: 0, papersWithVectors: 0, groups: 0, stale: 0, missing: 0, invalidFiles: 0,
      papersWithoutProfileSources: 0, orphanFiles: 0, papersPending: 0,
    }
    // Groups whose stored vector is missing or no longer matches the published profile.
    // Profile text only (Chinese summary, topic labels, genre): never question text or answers.
    const pending = []
    const loadedPaperIds = new Set()
    // Orphan = a side-store file whose paper has no current publication. A published paper that
    // only lacks profile sources is counted under papersWithoutProfileSources, not here.
    const publishedPaperIds = new Set()
    if (!existsSync(paperAssetsDir)) return yield* finish()
    for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !PAPER_ID_PATTERN.test(entry.name)) continue
      yield
      const paths = publishedAssetPaths(paperAssetsDir, entry.name, { indexed: true })
      if (!paths || !existsSync(paths.assetPath)) continue
      const { baseDir } = paths
      publishedPaperIds.add(entry.name)
      const summariesPath = path.join(baseDir, 'paragraph-summaries-v1.json')
      const metadataPath = path.join(baseDir, 'public-search-metadata-v1.json')
      if (!existsSync(summariesPath) || !existsSync(metadataPath)) { stats.papersWithoutProfileSources += 1; continue }
      stats.papers += 1
      try {
        const publicSearchMetadata = readJson(metadataPath)
        const paperId = String(publicSearchMetadata.paperId || entry.name)
        const profiles = buildPaperProfiles({ paragraphSummaries: readJson(summariesPath), publicSearchMetadata })
        loadedPaperIds.add(paperId)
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
        let used = 0
        let textHashes = null
        const pendingBefore = pending.length
        for (const [groupId, profile] of profiles) {
          const found = storedDocs.map(doc => doc.get(groupId)).filter(Boolean)
          const vector = found.find(item => item.profileHash === profile.profileHash)
          if (!vector) {
            const reason = found.length ? 'stale' : 'missing'
            stats[reason] += 1
            textHashes ??= canonicalTextHashes(baseDir)
            pending.push({
              kind: 'passage', paperId, groupId, family: profile.family, reason,
              profileText: profile.profileText, profileHash: profile.profileHash,
              textHash: textHashes.get(groupId) ?? found[0]?.textHash ?? null,
            })
            continue
          }
          ids.push(groupId)
          rows.push({ groupId, paperId, family: profile.family, textHash: vector.textHash })
          vectors.push(vector.vector)
          used += 1
        }
        if (used) stats.papersWithVectors += 1
        if (pending.length > pendingBefore) stats.papersPending += 1
      } catch (error) {
        warn(`[similar-vectors] 忽略 ${entry.name}：${error.message}`)
      }
    }
    if (existsSync(vectorsDir)) {
      for (const name of readdirSync(vectorsDir)) {
        if (name.endsWith('.json') && !loadedPaperIds.has(name.slice(0, -5)) && !publishedPaperIds.has(name.slice(0, -5))) stats.orphanFiles += 1
      }
    }
    yield 'files'
    return yield* finish()

    function* finish() {
      const calibration = calibrationFor(EMBEDDING_VERSION)
      const matrix = yield* prepareVectorMatrixSteps(vectors, calibration)
      stats.groups = ids.length
      generation += 1
      return {
        generation, embeddingVersion: EMBEDDING_VERSION, calibration,
        ids, rows, indexById: new Map(ids.map((id, index) => [id, index])), matrix, stats, pending,
      }
    }
  }

  function build() {
    const steps = buildSteps()
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }

  // Runs the same steps in slices, taking turns with the other background builds. Stops early
  // (null) once `isStale()` says a change landed, so an outdated build does not keep reading
  // the whole library.
  let lastBuild = null
  const buildSliced = isStale => runSliced(buildSteps(), {
    task: 'similar-vectors', sliceMs: buildSliceMs, isStale, report: stats => { lastBuild = stats },
  })

  let warnedNoReader = false
  function getSnapshot() {
    if (cache !== null) return cache
    return adopt(syncLibraryScan('similar-vectors', build))
  }

  function adopt(snapshot) {
    if (!hasPublicationRequest()) {
      if (!warnedNoReader) {
        warnedNoReader = true
        warn('[similar-vectors] 没有发布记录读者，这次快照不缓存（只认旧的 latest/ 布局）')
      }
      return snapshot
    }
    cache = snapshot
    if (cache.stats.stale || cache.stats.invalidFiles) {
      warn(`[similar-vectors] 已加载 ${cache.stats.groups} 组；过期 ${cache.stats.stale}，缺失 ${cache.stats.missing}，坏文件 ${cache.stats.invalidFiles}`)
    }
    if (!cache.calibration && cache.stats.groups) {
      warn(`[similar-vectors] ${EMBEDDING_VERSION} 没有校准过的分数线，相似篇章全部退回规则`)
    }
    return cache
  }

  /**
   * The one entry for building outside a request (warm-up, daily checks):
   * inside runWithReader's own context, which replaces whatever request
   * context the timer inherited. Without runWithReader nothing is built.
   */
  let epoch = 0
  let inflight = null
  // One background build at a time: callers during a build share it. A build overtaken by a
  // change stops and starts over (at most twice; the last attempt then runs to the end).
  function buildInBackground() {
    if (cache !== null) return Promise.resolve(cache)
    if (!runWithReader) return Promise.resolve(null)
    inflight ??= (async () => {
      for (let attempt = 0; ; attempt++) {
        // A new reader per attempt: a reader remembers the publications it has looked up, so
        // the old one would build the versions the publish just replaced.
        const built = await runWithReader(async () => {
          const started = epoch
          const snapshot = await buildSliced(() => attempt < 2 && started !== epoch)
          if (cache !== null) return cache
          // Changed during the last attempt: hand the result back but leave the cache empty;
          // the pending rewarm (or the next request) builds again.
          if (snapshot === null || started !== epoch) return snapshot
          return adopt(snapshot)
        })
        if (built !== null) return built
      }
    })().finally(() => { inflight = null })
    return inflight
  }

  function invalidate() {
    epoch += 1
    cache = null
    if (warmTimer) { clearTimeout(warmTimer); warmTimer = null }
  }

  // Builds the snapshot off the request path (≈0.85 s for 2.4k groups, in ≤8 ms slices), so
  // the first teacher after a start or an upload does not wait for it.
  // Trailing debounce: invalidate() cancels a pending warm, so each new
  // invalidate + warm pushes the rebuild back.
  let warmTimer = null
  function warm({ delayMs = 0 } = {}) {
    if (cache !== null || warmTimer) return
    warmTimer = setTimeout(() => {
      warmTimer = null
      buildInBackground().catch(error => warn(`[similar-vectors] 预热失败：${error?.message || error}`))
    }, delayMs)
    warmTimer.unref?.()
  }

  /**
   * Atomically stores one paper's uploaded vectors. Does not need the paper to be published yet.
   * merge: keep the stored groups the upload does not name (filling only pending groups,
   * BUB-384). A stored file of another embedding version is replaced, never mixed.
   */
  function writePaperVectors(paperId, uploaded, { merge = false } = {}) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new SimilarVectorsError('paperId 格式不对')
    validateSimilarVectorsDocument(uploaded, paperId)
    mkdirSync(vectorsDir, { recursive: true })
    const file = path.join(vectorsDir, `${paperId}.json`)
    let document = uploaded
    if (merge && existsSync(file)) {
      let stored = null
      try {
        stored = readJson(file)
        validateSimilarVectorsDocument(stored, paperId)
      } catch {
        stored = null
      }
      if (stored && stored.embeddingVersion === uploaded.embeddingVersion) {
        document = { ...stored, ...uploaded, model: uploaded.model ?? stored.model, groups: { ...stored.groups, ...uploaded.groups } }
      }
    }
    const decoded = validateSimilarVectorsDocument(document, paperId)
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
    rewarm()
    return { paperId, groups: decoded.size, uploadedGroups: Object.keys(uploaded.groups).length,
      merged: document !== uploaded, embeddingVersion: document.embeddingVersion }
  }

  /** Drop the snapshot now; rebuild after `rewarmQuietMs` without another change. */
  function rewarm() {
    invalidate()
    if (autoWarm) warm({ delayMs: rewarmQuietMs })
  }

  return { buildInBackground, getSnapshot, invalidate, isWarm: () => cache !== null, lastBuild: () => lastBuild, rewarm, warm, writePaperVectors }
}

/**
 * The pending list for one kind, read from the snapshot (no disk scan per request).
 * Without paperId at most `limit` groups come back; `total` is the full count.
 */
export function listPendingVectors(snapshot, { kind = 'passage', paperId = null, limit = PENDING_DEFAULT_LIMIT } = {}) {
  if (!VECTOR_KINDS.includes(kind)) throw new SimilarVectorsError(`kind 只支持 ${VECTOR_KINDS.join('、')}`)
  if (paperId != null && !PAPER_ID_PATTERN.test(String(paperId))) throw new SimilarVectorsError('paperId 格式不对')
  const all = (snapshot?.pending || []).filter(item => item.kind === kind && (paperId == null || item.paperId === paperId))
  const items = paperId == null ? all.slice(0, limit) : all
  return {
    kind,
    embeddingVersion: EMBEDDING_VERSION,
    total: all.length,
    papers: new Set(all.map(item => item.paperId)).size,
    items: items.map(({ paperId: id, groupId, family, reason, profileText, profileHash, textHash: hash }) => ({
      paperId: id, groupId, family, reason, profileText, profileHash, textHash: hash,
    })),
  }
}

/** Aggregate counts for the daily vector health log (no ids, no text). */
export function vectorHealthCounts(snapshot) {
  const stats = snapshot?.stats || {}
  return {
    kind: 'passage',
    papers: stats.papers ?? 0,
    papersWithVectors: stats.papersWithVectors ?? 0,
    groups: (stats.groups ?? 0) + (stats.stale ?? 0) + (stats.missing ?? 0),
    fresh: stats.groups ?? 0,
    stale: stats.stale ?? 0,
    missing: stats.missing ?? 0,
    papersPending: stats.papersPending ?? 0,
    invalidFiles: stats.invalidFiles ?? 0,
    papersWithoutProfileSources: stats.papersWithoutProfileSources ?? 0,
    orphanFiles: stats.orphanFiles ?? 0,
  }
}

function dot(matrix, a, b) {
  const offsetA = a * EMBEDDING_DIMENSIONS
  const offsetB = b * EMBEDDING_DIMENSIONS
  let sum = 0
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 1) sum += matrix[offsetA + i] * matrix[offsetB + i]
  return sum
}

export function similarityBand(similarity, calibration) {
  return similarity >= calibration.strong ? '很像' : '相近'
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
 * @returns null when the seed has no usable vector or the vector version has
 *          no calibrated score lines (caller falls back to rules). Fewer than
 *          `limit` results when fewer candidates clear the floor: never padded.
 */
export function rankByVector(snapshot, seedGroupId, { limit, exclude = new Set(), isEligible = () => true, fetchMeta = () => new Map() }) {
  const calibration = snapshot.calibration
  if (!calibration) return null
  const seedIndex = snapshot.indexById.get(seedGroupId)
  if (seedIndex == null) return null
  const seed = snapshot.rows[seedIndex]

  const scored = []
  for (let index = 0; index < snapshot.rows.length; index += 1) {
    const row = snapshot.rows[index]
    if (index === seedIndex || row.family !== seed.family || row.paperId === seed.paperId) continue
    if (exclude.has(row.groupId)) continue
    if (seed.textHash && row.textHash === seed.textHash) continue
    const similarity = dot(snapshot.matrix, seedIndex, index)
    if (similarity < calibration.floor) continue
    // Last: a visibility check costs more than the score (BUB-559).
    if (!isEligible(row.groupId)) continue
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
    candidate.final = candidate.similarity + (candidate.realExam ? calibration.realExamBonus : 0)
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
      const value = calibration.mmrLambda * pool[i].final - (1 - calibration.mmrLambda) * redundancy
      if (value > bestValue + 1e-12) { bestValue = value; bestIndex = i }
    }
    picked.push(pool.splice(bestIndex, 1)[0])
  }

  return {
    seed,
    ranker: calibration.ranker,
    totalInPool,
    results: picked.map(candidate => ({
      groupId: candidate.groupId,
      paperId: candidate.row.paperId,
      similarity: Math.round(candidate.similarity * 10000) / 10000,
      final: Math.round(candidate.final * 10000) / 10000,
      band: similarityBand(candidate.similarity, calibration),
      realExam: candidate.realExam,
    })),
  }
}
