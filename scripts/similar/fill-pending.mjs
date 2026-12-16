#!/usr/bin/env node
// BUB-384 (Plan「检索、相似篇章与听力推荐算法完善方案」第二节第 2 项, Owner 2026-12-10):
// fill the vectors the server reports as pending (stale or missing), and nothing else.
//
//   node scripts/similar/fill-pending.mjs <paperId>      one paper (after a publish or repair)
//   node scripts/similar/fill-pending.mjs --all          every pending group, 200 at a time
//   options: --kind passage|listening (default passage)  --dry-run (list, do not embed)
//   listening (BUB-475): one vector per listening material, from its Chinese summary.
//
// Idempotent: the server computes the pending list from the published profiles, so a second
// run finds nothing to do. Only the pending groups are embedded; the upload is merged into
// the stored file (PUT ?merge=1), so fresh groups are kept as they are.
// Talks to the Review origin through review.mjs (same credentials and target as the import).
// Runs where the model can run (Mac or cloud), never on the production host.
// --all skips a paper after one failure in the run; if failing papers fill the first 200 pending
// groups, later papers wait: fix the failing ones and run again (exit code 1, remaining > 0).
// Install once: npm ci --prefix scripts/similar
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EMBEDDING_DIMENSIONS, EMBEDDING_INSTRUCTION, EMBEDDING_MODEL_DTYPE, EMBEDDING_MODEL_ID, EMBEDDING_VERSION,
  SIMILAR_VECTORS_SCHEMA_VERSION, profileHash,
} from '../../shared/similar/profile.mjs'
import {
  LISTENING_EMBEDDING_INSTRUCTION, LISTENING_EMBEDDING_VERSION, LISTENING_VECTORS_SCHEMA_VERSION, listeningProfileHash,
} from '../../shared/similar/listeningProfile.mjs'
import { encodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REVIEW = path.join(root, 'scripts/import-pipeline/review.mjs')
const MAX_ROUNDS = 50

const MODEL = { id: EMBEDDING_MODEL_ID, dtype: EMBEDDING_MODEL_DTYPE, dimensions: EMBEDDING_DIMENSIONS, encoding: 'float16-le-base64' }

// One entry per vector kind: its embedding version, profile hash, instruction and upload shape.
export const KINDS = Object.freeze({
  passage: Object.freeze({
    embeddingVersion: EMBEDDING_VERSION, hash: profileHash, instruction: EMBEDDING_INSTRUCTION,
    document: (paperId, entries) => ({
      schemaVersion: SIMILAR_VECTORS_SCHEMA_VERSION, embeddingVersion: EMBEDDING_VERSION, model: MODEL, paperId,
      groups: Object.fromEntries(entries.map(([item, vector]) => [item.groupId, {
        family: item.family, profileHash: item.profileHash, textHash: item.textHash ?? null, vector,
      }])),
    }),
  }),
  listening: Object.freeze({
    embeddingVersion: LISTENING_EMBEDDING_VERSION, hash: listeningProfileHash, instruction: LISTENING_EMBEDDING_INSTRUCTION,
    document: (paperId, entries) => ({
      schemaVersion: LISTENING_VECTORS_SCHEMA_VERSION, embeddingVersion: LISTENING_EMBEDDING_VERSION, model: MODEL, paperId,
      materials: Object.fromEntries(entries.map(([item, vector]) => [item.segmentId ?? item.groupId, { profileHash: item.profileHash, vector }])),
    }),
  }),
})

function kindOf(kind) {
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`--kind 只支持 ${Object.keys(KINDS).join('、')}`)
  return KINDS[kind]
}

/**
 * One paper's upload document from its pending items (all must belong to that paper).
 * embed(text, { instruction }) → unit Float32Array.
 */
export async function buildPendingDocument(paperId, items, embed, { kind = 'passage' } = {}) {
  const spec = kindOf(kind)
  const entries = []
  for (const item of items) {
    if (item.paperId !== paperId) throw new Error(`${item.groupId} 不属于 ${paperId}`)
    // The server hashes the same profile text; a mismatch means the two sides disagree on
    // the profile recipe, and a vector computed here would be dropped as stale anyway.
    if (spec.hash(item.profileText) !== item.profileHash) {
      throw Object.assign(new Error(`${item.groupId} 画像哈希对不上，本机和服务器的画像规则不一致：先把本机代码更新到线上同一版`),
        { code: 'PROFILE_RECIPE_MISMATCH' })
    }
    entries.push([item, encodeFloat16Base64(await embed(item.profileText, { instruction: spec.instruction }))])
  }
  return spec.document(paperId, entries)
}

/**
 * Core loop, with the server and the model passed in (tests use fakes).
 * fetchPending(paperId|null) → { kind, embeddingVersion, total, items }
 * upload(paperId, document) → server reply
 */
export async function fillPending({ paperId = null, kind = 'passage', dryRun = false, fetchPending, upload, embed, log = () => {} }) {
  const spec = kindOf(kind)
  const summary = { kind, papers: 0, groups: 0, failed: [], dryRun, remaining: null }
  const tried = new Set()
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const pending = await fetchPending(paperId)
    if (pending.embeddingVersion !== spec.embeddingVersion) {
      throw new Error(`服务器要 ${pending.embeddingVersion}，本机是 ${spec.embeddingVersion}：先把本机代码更新到线上同一版`)
    }
    const byPaper = new Map()
    for (const item of pending.items) {
      if (tried.has(item.paperId)) continue
      if (!byPaper.has(item.paperId)) byPaper.set(item.paperId, [])
      byPaper.get(item.paperId).push(item)
    }
    summary.remaining = pending.total
    if (dryRun) {
      summary.papers = new Set(pending.items.map(item => item.paperId)).size
      summary.groups = pending.items.length
      summary.preview = pending.items.map(({ paperId: id, groupId, reason }) => ({ paperId: id, groupId, reason }))
      return summary
    }
    if (byPaper.size === 0) break
    for (const [id, pageItems] of byPaper) {
      tried.add(id)
      try {
        // The --all page is capped at 200 groups; take this paper's full list.
        const items = paperId ? pageItems : (await fetchPending(id)).items
        if (!items.length) continue
        const document = await buildPendingDocument(id, items, embed, { kind })
        const result = await upload(id, document)
        summary.papers += 1
        summary.groups += items.length
        log(`[fill-pending] ${id}：补 ${items.length} 组（${items.map(item => item.reason).join('、')}），服务器现存 ${result?.groups ?? result?.materials ?? '?'} 组`)
      } catch (error) {
        // A recipe mismatch is not this paper's problem: every paper would fail the same way.
        if (error?.code === 'PROFILE_RECIPE_MISMATCH') throw error
        summary.failed.push({ paperId: id, error: String(error?.message || error).slice(0, 300) })
        log(`[fill-pending] ${id} 失败：${error?.message || error}`)
      }
    }
    if (paperId) break
  }
  const after = await fetchPending(paperId)
  summary.remaining = after.total
  return summary
}

function reviewJson(args) {
  const output = execFileSync(process.execPath, [REVIEW, ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const line = output.trim().split('\n').filter(Boolean).pop()
  return JSON.parse(line)
}

function parseArgs(argv) {
  const args = { paperId: null, all: false, kind: 'passage', dryRun: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--all') args.all = true
    else if (arg === '--dry-run') args.dryRun = true
    else if (arg === '--kind') args.kind = argv[++i]
    else if (arg === '--help' || arg === '-h') args.help = true
    else if (!args.paperId && /^paper-[a-z0-9-]+$/u.test(arg)) args.paperId = arg
    else throw new Error(`参数不认识：${arg}`)
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || (!args.paperId && !args.all) || (args.paperId && args.all)) {
    console.error('用法：node scripts/similar/fill-pending.mjs <paperId> | --all [--kind passage|listening] [--dry-run]')
    process.exit(args.help ? 0 : 2)
  }
  const { embedText } = args.dryRun ? { embedText: null } : await import('./lib.mjs')
  const temp = mkdtempSync(path.join(os.tmpdir(), 'eqb-fill-pending-'))
  try {
    const summary = await fillPending({
      paperId: args.paperId,
      kind: args.kind,
      dryRun: args.dryRun,
      fetchPending: id => reviewJson(['similar-pending', id || '--all', '--kind', args.kind]),
      upload: (id, document) => {
        const file = path.join(temp, `${id}.json`)
        writeFileSync(file, `${JSON.stringify(document)}\n`)
        return reviewJson(['push-similar-vectors', id, '--file', file, '--merge', '--kind', args.kind])
      },
      embed: embedText,
      log: message => console.error(message),
    })
    console.log(JSON.stringify(summary))
    if (summary.failed.length) process.exitCode = 1
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`[fill-pending] ${error?.message || error}`)
    process.exit(1)
  })
}
