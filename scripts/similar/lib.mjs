// Offline embedding core for similar passages v3 (S1). Runs on the Owner's Mac
// or in a cloud session, never on the production server (the model process
// needs ~1.4 GB RSS; the host has 3.7 GB in total).
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  EMBEDDING_DIMENSIONS, EMBEDDING_INSTRUCTION, EMBEDDING_MODEL_DTYPE, EMBEDDING_MODEL_ID, EMBEDDING_VERSION,
  SIMILAR_VECTORS_FILE_NAME, SIMILAR_VECTORS_SCHEMA_VERSION, blockTreeText, buildPaperProfiles, textHash,
} from '../../shared/similar/profile.mjs'
import { encodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'

const ENGLISH_SOURCES = [
  // Local import working directory (scripts/import-pipeline/papers/<id>/).
  ['materialization/nck1-source-materialization-v1.json', json => json.groups?.map(group => [group.groupId, group.blocks])],
  // Import-ops revision directory.
  ['sealed-publication/canonical/canonical-question-groups-v1.json', canonicalGroups],
  // Published paper-asset version directory.
  ['canonical/canonical-question-groups-v1.json', canonicalGroups],
]

function canonicalGroups(json) {
  return json.groups?.map(group => [group.identity?.groupId, group.content])
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

export function readPaperInputs(dir) {
  const summariesPath = path.join(dir, 'paragraph-summaries-v1.json')
  const metadataPath = path.join(dir, 'public-search-metadata-v1.json')
  if (!existsSync(summariesPath)) throw new Error(`缺少 ${summariesPath}`)
  if (!existsSync(metadataPath)) throw new Error(`缺少 ${metadataPath}`)
  const paragraphSummaries = readJson(summariesPath)
  const publicSearchMetadata = readJson(metadataPath)
  const englishByGroup = new Map()
  for (const [relative, pick] of ENGLISH_SOURCES) {
    const file = path.join(dir, relative)
    if (!existsSync(file)) continue
    for (const [groupId, tree] of pick(readJson(file)) || []) {
      if (groupId && !englishByGroup.has(groupId)) englishByGroup.set(String(groupId), blockTreeText(tree))
    }
    break
  }
  return { paragraphSummaries, publicSearchMetadata, englishByGroup }
}

let extractorPromise = null

export async function loadExtractor({ quiet = false } = {}) {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { env, pipeline } = await import('@huggingface/transformers')
      env.cacheDir = process.env.EQB_EMBED_CACHE || path.join(os.homedir(), '.cache', 'eqb-embeddings')
      env.allowLocalModels = false
      const started = Date.now()
      const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL_ID, {
        dtype: EMBEDDING_MODEL_DTYPE,
        // One thread: ONNX Runtime reductions are then order-stable, so the same
        // profile gives byte-identical vectors run after run (Spec 一致性测试).
        session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
      })
      if (!quiet) console.error(`[embed] 模型已加载 ${EMBEDDING_MODEL_ID} (${EMBEDDING_MODEL_DTYPE})，${Date.now() - started} ms`)
      return extractor
    })()
  }
  return extractorPromise
}

/**
 * instruction: the query prefix of the vector kind (passages by default; listening materials pass
 * LISTENING_EMBEDDING_INSTRUCTION). The passage call is unchanged, so passage vectors stay byte-identical.
 */
export async function embedText(text, { instruction = EMBEDDING_INSTRUCTION } = {}) {
  const extractor = await loadExtractor()
  // One text per call: no padding, so batch composition cannot change a vector.
  const output = await extractor(`${instruction}${text}`, { pooling: 'last_token', normalize: true })
  const vector = Float32Array.from(output.data)
  if (vector.length !== EMBEDDING_DIMENSIONS) throw new Error(`向量维度 ${vector.length}，应为 ${EMBEDDING_DIMENSIONS}`)
  return vector
}

/**
 * Builds the similar-vectors-v1 document for one paper. `previous` (an older
 * document for the same paper) lets unchanged profiles reuse their vectors.
 */
export async function buildSimilarVectors({ paragraphSummaries, publicSearchMetadata, englishByGroup }, { previous = null } = {}) {
  const paperId = String(publicSearchMetadata?.paperId || paragraphSummaries?.paperId || '')
  if (!paperId) throw new Error('无法确定 paperId')
  const profiles = buildPaperProfiles({ paragraphSummaries, publicSearchMetadata })
  const reusable = previous?.embeddingVersion === EMBEDDING_VERSION ? previous.groups || {} : {}
  const groups = {}
  let embedded = 0
  for (const groupId of [...profiles.keys()].sort()) {
    const profile = profiles.get(groupId)
    const old = reusable[groupId]
    const vector = old?.profileHash === profile.profileHash && typeof old.vector === 'string'
      ? old.vector
      : (embedded += 1, encodeFloat16Base64(await embedText(profile.profileText)))
    groups[groupId] = {
      family: profile.family,
      profileHash: profile.profileHash,
      textHash: textHash(englishByGroup.get(groupId)),
      vector,
    }
  }
  return {
    document: {
      schemaVersion: SIMILAR_VECTORS_SCHEMA_VERSION,
      embeddingVersion: EMBEDDING_VERSION,
      model: { id: EMBEDDING_MODEL_ID, dtype: EMBEDDING_MODEL_DTYPE, dimensions: EMBEDDING_DIMENSIONS, encoding: 'float16-le-base64' },
      paperId,
      sourceDigest: publicSearchMetadata?.sourceDigest || null,
      candidateDigest: publicSearchMetadata?.candidateDigest || null,
      groups,
    },
    stats: { profiles: profiles.size, embedded, reused: profiles.size - embedded },
  }
}

export function writeJsonAtomic(file, value) {
  const temp = `${file}.tmp-${process.pid}`
  writeFileSync(temp, `${JSON.stringify(value)}\n`)
  renameSync(temp, file)
}

export { SIMILAR_VECTORS_FILE_NAME }
