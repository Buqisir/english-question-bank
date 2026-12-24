#!/usr/bin/env node
// Adds the missing public-search-metadata-v1.json to a paper's latest sealed Candidate (Owner
// 2026-12-10: five current papers had none, so similar passages and search had no profile).
//   prepare --paper ID --work DIR [--fix analysis-x.json=PATH]
//                                   hydrate the Candidate, write DIR/request.json for an author; --fix swaps
//                                   in a corrected lecture file when the sealed one no longer passes today's
//                                   validator (a locate sentence the splitter now cuts differently)
//   merge --work DIR --authored F   finalize the authored metadata into a new bundle; nothing else changes
//   push --work DIR                 upload the bundle as a new Candidate (lecture-redo push)
//   gist-prepare --paper ID --work DIR
//                                   for a Candidate that has metadata: write DIR/gist-request.json listing the
//                                   groups with no lecture overview and no gist, with their paragraph summaries
//   merge --work DIR --gists F      add F's {groupId: gist} to the existing metadata (Owner 2026-12-10 「只补大意」)
// Soft-publish with `review.mjs soft-publish ID --revision REV` as for any repair.
import { deepStrictEqual } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { buildNck1SealedReviewProjection, loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { finalizePublicSearchMetadata, preparePublicSearchMetadataRequest, validatePublicSearchMetadata } from '../../server/paper-import-ai/publicSearchMetadata.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { PRODUCT_MANIFEST, productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { digestJson, sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { prepareSealedCandidate, pushPreparedCandidate } from './lecture-redo.mjs'
import { authoredSearchMetadata, SEARCH_METADATA_FILE } from './lib-search-metadata-replay.mjs'
import { hydratedEvidenceBase, importLocalReviewCandidate, prepareReviewPush, reboundProductManifestBytes } from './review.mjs'

export { SEARCH_METADATA_FILE }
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
  return { projection, materialization: projectEffectiveAnswers(loaded.materialization, loaded.answerCorrections), sourceDigest: imported.candidate.source.sha256,
    candidateDigest: imported.candidate.candidateDigest }
}

// The sealed copy plus the lecture fixes prepare recorded (work/fixes/<name>); merge starts from it.
// A lecture fix changes the analysis digest the frozen analysis PDF is bound to, so the products are
// frozen again from the fixed lecture (as lecture-redo merge does); the four student PDFs stay byte-equal.
function sourceCopy(work, base) {
  const source = path.join(work, 'source')
  if (!existsSync(source)) {
    const staging = mkdtempSync(path.join(work, '.source-'))
    cpSync(path.join(work, 'sealed'), path.join(staging, 'copy'), { recursive: true })
    for (const name of fixedFiles(work)) cpSync(path.join(work, 'fixes', name), path.join(staging, 'copy', name))
    if (fixedFiles(work).length) {
      if (!base) throw new Error('有讲评修正时需要封存版信息才能重冻 PDF 产品')
      execFileSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'), '--paper-dir', path.join(staging, 'copy'),
        '--replay-references-from-revision', base.id], { stdio: 'inherit' })
    }
    renameSync(path.join(staging, 'copy'), source)
    rmSync(staging, { recursive: true, force: true })
  }
  return source
}
// Only the metadata, the fixed lecture files and (with a fix) the refrozen analysis PDF and product
// manifest may differ from the base revision; the four student PDFs and every other file stay byte-equal.
// prepareReviewPush rebinds an older manifest whose inputDigest predates today's print-input rule, so
// without a fix the manifest may also equal that rebind (same rule as enrich.mjs), and nothing else.
export function assertOnlyReplacedFilesChanged(files, baseFiles, fixes = [], reboundManifestSha = null) {
  const rebound = reboundManifestSha && files.find(file => file.path === PRODUCT_MANIFEST)?.sha256 === reboundManifestSha
  const refrozen = fixes.length ? [PRODUCT_MANIFEST, 'products/analysis.pdf'] : rebound ? [PRODUCT_MANIFEST] : []
  const replaced = new Set([SEARCH_METADATA_FILE, ...fixes, ...refrozen])
  const kept = list => list.filter(file => !replaced.has(file.path))
    .map(({ path: p, sha256, byteLength, mediaType, role }) => ({ p, sha256, byteLength, mediaType, role }))
    .sort((a, b) => a.p.localeCompare(b.p))
  deepStrictEqual(kept(files), kept(baseFiles), '除检索 metadata 外有文件变化')
}
// The one manifest a rebind may produce: the sealed bytes with only inputDigest recomputed from sealed inputs.
export function sealedReboundManifestSha(sealed, files) {
  const file = path.join(sealed, PRODUCT_MANIFEST)
  if (!existsSync(file)) return null
  deepStrictEqual(sha256(readFileSync(file)), files.find(entry => entry.path === PRODUCT_MANIFEST)?.sha256, '本地封存的 PDF 清单与基线登记的不同')
  const digest = productInputDigest(sealed, files)
  return readJson(file).inputDigest === digest ? null : sha256(reboundProductManifestBytes(readJson(file), digest))
}
const fixedFiles = work => existsSync(path.join(work, 'fixes')) ? readdirSync(path.join(work, 'fixes')) : []

async function prepare(work, paperId, fixes) {
  const { base, sealed } = await prepareSealedCandidate(work, paperId)
  if (existsSync(path.join(sealed, SEARCH_METADATA_FILE))) throw new Error(`${paperId} 的 Candidate 已有 ${SEARCH_METADATA_FILE}，不用补`)
  // A rerun with other --fix files must not merge the copy built from the previous ones.
  rmSync(path.join(work, 'source'), { recursive: true, force: true })
  rmSync(path.join(work, 'fixes'), { recursive: true, force: true })
  for (const fix of fixes) {
    const [name, file] = fix.split('=')
    if (!/^analysis-[a-z-]+\.json$/u.test(name || '') || !existsSync(path.join(sealed, name)) || !file) throw new Error(`--fix 只能替换已有的讲评文件：${fix}`)
    mkdirSync(path.join(work, 'fixes'), { recursive: true })
    cpSync(path.resolve(file), path.join(work, 'fixes', name))
  }
  const { materialization, sourceDigest, candidateDigest } = binding(sourceCopy(work, base), base)
  const request = preparePublicSearchMetadataRequest({ materialization, sourceDigest, candidateDigest })
  request.prompt = readFileSync(path.join(root, 'prompts/public-search-metadata-v1.md'), 'utf8')
  writeJson(path.join(work, 'request.json'), { ...request, baseRevisionId: base.id })
  console.log(JSON.stringify({ paperId, baseRevisionId: base.id, groups: request.sourceGroups.length, request: path.join(work, 'request.json') }))
}

// Groups whose lecture has an overview already show it as 大意; the rest need a gist.
function lectureOverviews(sealed) {
  const overviews = new Set()
  for (const name of readdirSync(sealed).filter(file => /^analysis-[a-z-]+\.json$/u.test(file))) {
    for (const [groupId, group] of Object.entries(readJson(path.join(sealed, name)).groups ?? {})) {
      if (typeof group?.overview === 'string' && group.overview.trim()) overviews.add(groupId)
    }
  }
  return overviews
}

async function gistPrepare(work, paperId) {
  const { base, sealed } = await prepareSealedCandidate(work, paperId)
  const metadataFile = path.join(sealed, SEARCH_METADATA_FILE)
  if (!existsSync(metadataFile)) throw new Error(`${paperId} 的 Candidate 没有 ${SEARCH_METADATA_FILE}，先用 prepare 补元数据`)
  const { projection } = binding(sourceCopy(work, base), base)
  const assetGroups = projection.paperAsset.content.groups
  const metadata = readJson(metadataFile)
  const summaries = existsSync(path.join(sealed, 'paragraph-summaries-v1.json'))
    ? new Map(readJson(path.join(sealed, 'paragraph-summaries-v1.json')).groups.map(group => [group.groupId, group.paragraphs]))
    : new Map()
  const overviews = lectureOverviews(sealed)
  const groups = metadata.groups.filter(group => !overviews.has(group.groupId) && !group.gist)
    .map(group => ({ groupId: group.groupId, family: group.family, genre: group.genre,
      topicLabels: group.topicLabels, keywords: group.keywords ?? [],
      paragraphSummaries: (summaries.get(group.groupId) ?? []).map(paragraph => paragraph.summary) }))
  // A group without paragraph summaries (an application-writing prompt) is gisted from its own text.
  for (const group of groups) {
    if (!group.paragraphSummaries.length) group.material = JSON.stringify(assetGroups[group.groupId] ?? null).slice(0, 4000)
  }
  const request = { paperId, baseRevisionId: base.id,
    instruction: '每组写一句中文大意（8–120 字，一般 20–50 字），按段落摘要概括全篇讲了什么，不写题型、不写答案。输出 {groupId: gist}。',
    groups }
  writeJson(path.join(work, 'gist-request.json'), request)
  console.log(JSON.stringify({ paperId, baseRevisionId: base.id, needGist: groups.length,
    withoutSummaries: groups.filter(group => !group.paragraphSummaries.length).length }))
}

function gistAuthored(work, gistsFile) {
  const existing = readJson(path.join(work, 'sealed', SEARCH_METADATA_FILE))
  const gists = readJson(gistsFile)
  const request = readJson(path.join(work, 'gist-request.json'))
  const wanted = new Set(request.groups.map(group => group.groupId))
  for (const groupId of Object.keys(gists)) if (!wanted.has(groupId)) throw new Error(`不在请求里的题组：${groupId}`)
  const authored = authoredSearchMetadata(existing)
  for (const group of authored.groups) if (Object.hasOwn(gists, group.groupId)) group.gist = gists[group.groupId]
  const file = path.join(work, 'gist-authored.json')
  writeJson(file, authored)
  return file
}

function merge(work, authoredFile) {
  const sealed = path.join(work, 'sealed')
  const base = hydratedEvidenceBase(sealed)?.revision
  if (!base || !(existsSync(path.join(work, 'request.json')) || existsSync(path.join(work, 'gist-request.json')))) throw new Error('请先运行 prepare')
  const ready = path.join(work, 'ready')
  if (existsSync(ready)) throw new Error('该工作目录已合过稿')
  const source = sourceCopy(work, base)
  const { projection: before, materialization, sourceDigest, candidateDigest } = binding(source, base)
  const sidecar = finalizePublicSearchMetadata({ authored: readJson(authoredFile), materialization, sourceDigest, candidateDigest })
  const issues = validatePublicSearchMetadata({ sidecar, materialization, sourceDigest, candidateDigest })
  if (issues.length) throw new Error(`${issues[0].code}: ${issues[0].message}`)
  const staging = mkdtempSync(path.join(work, '.merge-'))
  try {
    const bundle = path.join(staging, 'bundle')
    cpSync(source, bundle, { recursive: true })
    const replacing = existsSync(path.join(work, 'gist-request.json'))
    writeFileSync(path.join(bundle, SEARCH_METADATA_FILE), `${stableStringify(sidecar)}\n`, { flag: replacing ? 'w' : 'wx' })
    const { manifest } = prepareReviewPush(bundle, { expectedBaseRevisionId: base.id, retainedFiles: base.manifest.files })
    assertOnlyReplacedFilesChanged(manifest.files, base.manifest.files, fixedFiles(work), sealedReboundManifestSha(sealed, base.manifest.files))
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
    fix: { type: 'string', multiple: true }, gists: { type: 'string' } } })
  if (!['prepare', 'gist-prepare', 'merge', 'push'].includes(command) || !values.work
    || ['prepare', 'gist-prepare'].includes(command) !== Boolean(values.paper)
    || (command === 'merge') !== (Boolean(values.authored) !== Boolean(values.gists))) {
    throw new Error('用法：search-metadata-redo.mjs prepare --paper ID --work DIR [--fix analysis-x.json=F] | gist-prepare --paper ID --work DIR | merge --work DIR (--authored F | --gists F) | push --work DIR')
  }
  const work = path.resolve(values.work)
  mkdirSync(work, { recursive: true })
  if (command === 'prepare') await prepare(work, values.paper, values.fix ?? [])
  else if (command === 'gist-prepare') await gistPrepare(work, values.paper)
  else if (command === 'merge') merge(work, values.gists ? gistAuthored(work, path.resolve(values.gists)) : path.resolve(values.authored))
  else await pushPreparedCandidate(work)
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
