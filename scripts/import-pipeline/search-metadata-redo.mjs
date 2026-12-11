#!/usr/bin/env node
// Adds the missing public-search-metadata-v1.json to a paper's latest sealed Candidate (Owner
// 2026-12-10: five current papers had none, so similar passages and search had no profile).
//   prepare --paper ID --work DIR [--fix analysis-x.json=PATH]
//                                   hydrate the Candidate, write DIR/request.json for an author; --fix swaps
//                                   in a corrected lecture file when the sealed one no longer passes today's
//                                   validator (a locate sentence the splitter now cuts differently)
//   merge --work DIR --authored F   finalize the authored metadata into a new bundle; nothing else changes
//   push --work DIR                 upload the bundle as a new Candidate (lecture-redo push)
// Soft-publish with `review.mjs soft-publish ID --revision REV` as for any repair.
import { deepStrictEqual } from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { buildNck1SealedReviewProjection, loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { finalizePublicSearchMetadata, preparePublicSearchMetadataRequest, validatePublicSearchMetadata } from '../../server/paper-import-ai/publicSearchMetadata.mjs'
import { digestJson, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { prepareSealedCandidate, pushPreparedCandidate } from './lecture-redo.mjs'
import { hydratedEvidenceBase, importLocalReviewCandidate, prepareReviewPush } from './review.mjs'

export const SEARCH_METADATA_FILE = 'public-search-metadata-v1.json'
const root = path.resolve(import.meta.dirname, '../..')
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)

// The same binding review.mjs prepare/finalize-search-metadata uses for a local workspace.
function binding(sealed, base) {
  const projection = buildNck1SealedReviewProjection(sealed, base, { requireAnalyses: false })
  const loaded = loadNck1ReviewSource(sealed)
  const imported = importLocalReviewCandidate(sealed, loaded)
  if (!imported.candidate || imported.issues.length) {
    throw new Error(`${imported.issues[0]?.code || 'MATERIALIZATION_INVALID'}: ${imported.issues[0]?.message || 'Candidate derivation failed'}`)
  }
  deepStrictEqual(imported.candidate.candidateDigest, base.manifest.candidateDigest, '本地重算的 candidateDigest 与封存版不同')
  return { projection, materialization: loaded.materialization, sourceDigest: imported.candidate.source.sha256,
    candidateDigest: imported.candidate.candidateDigest }
}

// The sealed copy plus the lecture fixes prepare recorded (work/fixes/<name>); merge starts from it.
function sourceCopy(work) {
  const source = path.join(work, 'source')
  if (!existsSync(source)) {
    const staging = mkdtempSync(path.join(work, '.source-'))
    cpSync(path.join(work, 'sealed'), path.join(staging, 'copy'), { recursive: true })
    for (const name of fixedFiles(work)) cpSync(path.join(work, 'fixes', name), path.join(staging, 'copy', name))
    renameSync(path.join(staging, 'copy'), source)
    rmSync(staging, { recursive: true, force: true })
  }
  return source
}
const fixedFiles = work => existsSync(path.join(work, 'fixes')) ? readdirSync(path.join(work, 'fixes')) : []

async function prepare(work, paperId, fixes) {
  const { base, sealed } = await prepareSealedCandidate(work, paperId)
  if (existsSync(path.join(sealed, SEARCH_METADATA_FILE))) throw new Error(`${paperId} 的 Candidate 已有 ${SEARCH_METADATA_FILE}，不用补`)
  for (const fix of fixes) {
    const [name, file] = fix.split('=')
    if (!/^analysis-[a-z-]+\.json$/u.test(name || '') || !existsSync(path.join(sealed, name)) || !file) throw new Error(`--fix 只能替换已有的讲评文件：${fix}`)
    mkdirSync(path.join(work, 'fixes'), { recursive: true })
    cpSync(path.resolve(file), path.join(work, 'fixes', name))
  }
  const { materialization, sourceDigest, candidateDigest } = binding(sourceCopy(work), base)
  const request = preparePublicSearchMetadataRequest({ materialization, sourceDigest, candidateDigest })
  request.prompt = readFileSync(path.join(root, 'prompts/public-search-metadata-v1.md'), 'utf8')
  writeJson(path.join(work, 'request.json'), { ...request, baseRevisionId: base.id })
  console.log(JSON.stringify({ paperId, baseRevisionId: base.id, groups: request.sourceGroups.length, request: path.join(work, 'request.json') }))
}

function merge(work, authoredFile) {
  const sealed = path.join(work, 'sealed')
  const base = hydratedEvidenceBase(sealed)?.revision
  if (!base || !existsSync(path.join(work, 'request.json'))) throw new Error('请先运行 prepare')
  const ready = path.join(work, 'ready')
  if (existsSync(ready)) throw new Error('该工作目录已合过稿')
  const source = sourceCopy(work)
  const { projection: before, materialization, sourceDigest, candidateDigest } = binding(source, base)
  const sidecar = finalizePublicSearchMetadata({ authored: readJson(authoredFile), materialization, sourceDigest, candidateDigest })
  const issues = validatePublicSearchMetadata({ sidecar, materialization, sourceDigest, candidateDigest })
  if (issues.length) throw new Error(`${issues[0].code}: ${issues[0].message}`)
  const staging = mkdtempSync(path.join(work, '.merge-'))
  try {
    const bundle = path.join(staging, 'bundle')
    cpSync(source, bundle, { recursive: true })
    writeFileSync(path.join(bundle, SEARCH_METADATA_FILE), `${stableStringify(sidecar)}\n`, { flag: 'wx' })
    const { manifest } = prepareReviewPush(bundle, { expectedBaseRevisionId: base.id })
    const replaced = new Set([SEARCH_METADATA_FILE, ...fixedFiles(work)])
    const files = list => list.filter(file => !replaced.has(file.path))
      .map(({ path: p, sha256, byteLength, mediaType, role }) => ({ p, sha256, byteLength, mediaType, role }))
      .sort((a, b) => a.p.localeCompare(b.p))
    deepStrictEqual(files(manifest.files), files(base.manifest.files), '除检索 metadata 外有文件变化')
    if (!manifest.files.some(file => file.path === SEARCH_METADATA_FILE)) throw new Error('待上传清单里没有检索 metadata')
    for (const key of ['sourceDigest', 'candidateDigest', 'visibleStructureDigest']) {
      deepStrictEqual(manifest[key], base.manifest[key], `${key} 发生变化`)
    }
    const local = { ...manifest, manifest, id: 'rev-local-search-metadata-redo', reviewKind: 'candidate',
      rendererBuildId: manifest.producerBuildId, evidenceBase: { revision: base, directory: sealed } }
    const after = finalizeProjection(bundle, local)
    const hardGate = projection => ({ questions: digestJson(projection.paperAsset.content.questions),
      answers: digestJson(projection.paperAsset.answerKey) })
    deepStrictEqual(hardGate(after), hardGate(before), '题目或答案有变化')
    deepStrictEqual(finalizeInventory(bundle, local, after), manifest.files.map(file => `${file.path}\0${file.mediaType}\0${file.role}`).sort())
    const subject = finalizeContentSubject(bundle, local, after)
    if (!subject.ok) throw new Error(`本地 finalize 失败：${subject.reasonCode}`)
    writeJson(path.join(staging, 'manifest.json'), manifest)
    writeJson(path.join(staging, 'merge-receipt.json'), { baseRevisionId: base.id, bundleDigest: manifest.bundleDigest,
      merged: [SEARCH_METADATA_FILE, ...fixedFiles(work)], resolvesIssueIds: manifest.resolvesIssueIds || [] })
    mkdirSync(path.dirname(ready), { recursive: true })
    renameSync(staging, ready)
    console.log(JSON.stringify({ status: 'local_finalized', baseRevisionId: base.id, groups: sidecar.groups.length, bundleDigest: manifest.bundleDigest }))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const { values } = parseArgs({ args, options: { paper: { type: 'string' }, work: { type: 'string' }, authored: { type: 'string' },
    fix: { type: 'string', multiple: true } } })
  if (!['prepare', 'merge', 'push'].includes(command) || !values.work || (command === 'prepare') !== Boolean(values.paper)
    || (command === 'merge') !== Boolean(values.authored)) {
    throw new Error('用法：search-metadata-redo.mjs prepare --paper ID --work DIR [--fix analysis-x.json=F] | merge --work DIR --authored F | push --work DIR')
  }
  const work = path.resolve(values.work)
  mkdirSync(work, { recursive: true })
  if (command === 'prepare') await prepare(work, values.paper, values.fix ?? [])
  else if (command === 'merge') merge(work, path.resolve(values.authored))
  else await pushPreparedCandidate(work)
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
