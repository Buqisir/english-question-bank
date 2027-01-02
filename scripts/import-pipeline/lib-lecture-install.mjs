// BUB-625 (Owner 2026-12-23): lectures are written, reviewed and installed before the production
// submit, so a new paper goes online as one version. `lecture` seals and merges them on the local
// Review; this module copies that merged result back into the paper directory and proves, at install
// and again at submit, that every group's question text, answers and IDs are the ones it was written on.
//
// The analyses need no `withTeachingAnalyses` flag: an installed staged file is always projected and
// validated, and leaving config.json alone keeps the print input digest, so the inspected question
// PDFs are reused byte for byte. That flag also lets a missing seven/cloze/grammar pass, hence the
// group list here is computed from the paper itself.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import { lectureItems } from '../../shared/paper-qa/lecturePanel.mjs'
import { paragraphNumberFindings } from '../../shared/paper-qa/paragraphNumbers.mjs'
import { cloneJson, digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { analysisPdfDigest } from './lib-fast-products.mjs'
import { buildLectureRequests } from './lecture-redo.mjs'
import { buildLocalReviewProjection } from './review.mjs'

export const LECTURE_INSTALL_FILE = 'lecture-install.json'
export const LECTURE_INSTALL_SCHEMA = 'lecture-install-v1'
const LISTENING_KEY = 'listening-unit'
const ANALYSIS_PDF = 'products/analysis.pdf'
const DIGESTS = ['sourceDigest', 'candidateDigest', 'visibleStructureDigest']

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const fileDigest = file => sha256(readFileSync(file))
// `material.paper` carries the digest of the whole paper: with it, one corrected word anywhere would
// send every group back to its writer (found on the 2026-12-23 rehearsal, 9 groups for one word).
export function lectureRequestDigest({ sourceGroup, authoritativeAnswers, pictures = [] }) {
  const { paper: _paper, ...material } = sourceGroup.material
  return digestJson(cloneJson({ sourceGroup: { ...sourceGroup, material }, authoritativeAnswers, pictures }))
}

const numbersLabel = numbers => numbers?.length
  ? (numbers.length === 1 ? `第 ${numbers[0]} 题` : `第 ${Math.min(...numbers)}–${Math.max(...numbers)} 题`) : '写作'
const label = group => `${group.key}（${numbersLabel(group.numbers)}）`

// What this paper needs, from its own groups: a paper with fewer readings or no listening needs fewer.
export function expectedLectures(paperDir, projection) {
  const { requested, withoutContract } = buildLectureRequests(paperDir, projection)
  return {
    groups: requested.map(({ key, path: file, numbers, request }) => ({ key, path: file, numbers,
      requestDigest: key === LISTENING_KEY ? null : lectureRequestDigest(request) })),
    withoutContract,
  }
}

export function readLectureInstall(fast) {
  const file = path.join(fast, LECTURE_INSTALL_FILE)
  if (!existsSync(file)) return null
  const receipt = readJson(file)
  if (receipt.schemaVersion !== LECTURE_INSTALL_SCHEMA) throw new Error(`讲评安装记录格式不认识：${file}`)
  return receipt
}

// Copy the merged lectures and their PDF into the paper directory. Anything that differs from what
// the lectures were written on stops here and names the groups; nothing is half installed.
export function installLectures({ paperDir, fast, work, project = buildLocalReviewProjection }) {
  const ready = path.join(work, 'ready')
  const bundle = path.join(ready, 'bundle')
  const manifest = readJson(path.join(ready, 'manifest.json'))
  const { baseRevisionId, bundleDigest, merged } = readJson(path.join(ready, 'merge-receipt.json'))
  const before = project(paperDir, { requireAnalyses: true })
  const { groups, withoutContract } = expectedLectures(paperDir, before)

  const changed = groups.filter(({ key, requestDigest }) => requestDigest !== null
    && lectureRequestDigest(readJson(path.join(work, 'requests', `${key}.request.json`))) !== requestDigest)
  if (changed.length) throw new Error(`讲评写好后题面、答案或题图变了，这些组要重写：${changed.map(label).join('、')}。先重跑 preview-local，再运行 lecture（没变的组沿用旧稿）`)
  const moved = DIGESTS.filter(key => manifest[key] !== before[key])
  if (moved.length) throw new Error(`本卷和写讲评时的本机版本不一致（${moved.join('、')}）。先重跑 preview-local，再运行 lecture`)
  const absent = groups.filter(({ key, path: file }) => key !== LISTENING_KEY && !merged.includes(file))
  if (absent.length) throw new Error(`合稿缺少讲评：${absent.map(label).join('、')}`)

  const sealed = new Map(manifest.files.map(file => [file.path, file]))
  for (const file of manifest.files) {
    if (fileDigest(path.join(bundle, file.path)) !== file.sha256) throw new Error(`合稿后文件有变化：${file.path}`)
  }
  // The question PDFs were inspected in the paper directory; the merged product manifest must describe
  // exactly those bytes, so pages and pictures cannot differ either.
  const current = readJson(path.join(paperDir, PRODUCT_MANIFEST))
  const next = readJson(path.join(bundle, PRODUCT_MANIFEST))
  if (current.inputDigest !== next.inputDigest) throw new Error('题卷 PDF 的输入和写讲评时不同。先重跑 finish 和 preview-local，再运行 lecture')
  for (const file of current.files.filter(({ path: name }) => name !== ANALYSIS_PDF)) {
    if (sealed.get(file.path)?.sha256 !== file.sha256 || fileDigest(path.join(paperDir, file.path)) !== file.sha256) {
      throw new Error(`题卷 PDF 和目检过的不是同一份：${file.path}`)
    }
  }

  const files = [...merged, ANALYSIS_PDF, PRODUCT_MANIFEST]
  const staging = path.join(fast, `.lecture-install-${process.pid}`)
  mkdirSync(staging, { recursive: true })
  const backups = files.map((file, index) => {
    const target = path.join(paperDir, file)
    const backup = existsSync(target) ? path.join(staging, `${index}.old`) : null
    if (backup) copyFileSync(target, backup)
    return { target, backup }
  })
  try {
    for (const file of files) {
      const target = path.join(paperDir, file)
      copyFileSync(path.join(bundle, file), `${target}.tmp`)
      renameSync(`${target}.tmp`, target)
    }
    // Validates every analysis against the current text and binds the frozen products to them.
    const after = project(paperDir, { requireAnalyses: true })
    for (const key of [...DIGESTS, 'analysisDigest']) {
      if (after[key] !== manifest[key]) throw new Error(`装回讲评后 ${key} 和本机审卷版本不同`)
    }
    const installed = expectedLectures(paperDir, after).groups
    if (digestJson(cloneJson(installed)) !== digestJson(cloneJson(groups))) throw new Error('装回讲评后题面、答案或编号有变化')
    const receipt = { schemaVersion: LECTURE_INSTALL_SCHEMA, paperId: before.paperId, installedAt: new Date().toISOString(),
      baseRevisionId, bundleDigest, analysisDigest: after.analysisDigest,
      ...Object.fromEntries(DIGESTS.map(key => [key, after[key]])),
      groups: groups.map(group => ({ ...group, sha256: fileDigest(path.join(paperDir, group.path)) })), withoutContract }
    const output = path.join(fast, LECTURE_INSTALL_FILE)
    writeFileSync(`${output}.tmp`, `${JSON.stringify(receipt, null, 2)}\n`)
    renameSync(`${output}.tmp`, output)
    return receipt
  } catch (error) {
    for (const { target, backup } of backups) {
      rmSync(`${target}.tmp`, { force: true })
      if (backup) copyFileSync(backup, target)
      else rmSync(target, { force: true })
    }
    throw error
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

// What a lecture says about the paper that the paper does not bear out: one problem per group, with everything found in it.
function wordingProblems(projection, groups) {
  const found = new Map()
  // D7 of the web walk: a lecture may only quote words the reader can find on the paper.
  const { groups: printed = {}, questions = {} } = projection.paperAsset?.content ?? {}
  const analyses = Object.fromEntries(Object.entries(projection.analysisSidecars ?? {}).map(([file, value]) => [file.replace(/-analysis-v\d+\.json$/u, ''), value]))
  const add = (no, reason) => {
    const group = groups.find(({ numbers }) => numbers?.includes(no))
    if (group) found.set(group, [...(found.get(group) ?? []), reason])
  }
  for (const { no, absentQuotes } of lectureItems({ analyses, groups: printed, questions }).items) {
    if (absentQuotes?.length) add(no, `第 ${no} 题的解析引用了卷面上没有的话：${absentQuotes.map(quote => `「${quote.slice(0, 60)}」`).join('、')}，要改成卷面原句`)
  }
  for (const { level, no, groupId, message } of paragraphNumberFindings({ analyses, groups: printed, questions })) {
    if (level === 'fail') add(no ?? questions[printed[groupId]?.questionIds?.[0]]?.questionNo, `${no ? `第 ${no} 题` : '题组开头'}的${message}`)
  }
  return [...found].map(([group, reasons]) => ({ ...group, status: 'stale', reason: reasons.join('；') }))
}

// The same for lectures just merged, while their writers can still change them. The listening lecture
// is not theirs: `finish` checks its quotes, and the submit check asks again.
export function mergedLectureProblems(work) {
  const bundle = path.join(work, 'ready/bundle')
  const projection = buildLocalReviewProjection(bundle, { requireAnalyses: true })
  return wordingProblems(projection, expectedLectures(bundle, projection).groups.filter(({ key }) => key !== LISTENING_KEY))
}

// Every reason a paper may not be submitted yet, one line per group.
export function lectureSubmitProblems({ paperDir, fast, project = buildLocalReviewProjection }) {
  const receipt = readLectureInstall(fast)
  // Files first: a removed or edited analysis makes the projection itself fail (or names only the
  // PDFs), and the person needs to know which group.
  const broken = (receipt?.groups ?? []).filter(({ key }) => key !== LISTENING_KEY).flatMap(group => {
    const file = path.join(paperDir, group.path)
    if (!existsSync(file)) return [{ ...group, status: 'missing', reason: '没有讲评' }]
    return fileDigest(file) === group.sha256 ? [] : [{ ...group, status: 'stale', reason: '讲评文件在复核后被改过' }]
  })
  if (broken.length) return { problems: broken, groups: receipt.groups, withoutContract: receipt.withoutContract }
  const projection = project(paperDir, { requireAnalyses: true })
  const { groups, withoutContract } = expectedLectures(paperDir, projection)
  const installed = new Map((receipt?.groups ?? []).map(group => [group.key, group]))
  const problems = []
  for (const group of groups) {
    const file = path.join(paperDir, group.path)
    const entry = installed.get(group.key)
    if (!existsSync(file)) problems.push({ ...group, status: 'missing', reason: '没有讲评' })
    // Round 2 writes the listening analysis and finish binds it (assertListeningAnalysisReady).
    else if (group.key === LISTENING_KEY) continue
    else if (!entry) problems.push({ ...group, status: 'missing', reason: '讲评没有经过复核和装回' })
    else if (entry.requestDigest !== group.requestDigest) problems.push({ ...group, status: 'stale', reason: '题面、答案或题图在写讲评后变了' })
  }
  problems.push(...wordingProblems(projection, groups).filter(({ key }) => !problems.some(problem => problem.key === key)))
  if (!problems.length && groups.some(({ key }) => key !== LISTENING_KEY)) {
    const digest = analysisPdfDigest(projection)
    const manifest = readJson(path.join(paperDir, PRODUCT_MANIFEST))
    if (!digest || manifest.analysisDigest !== digest || !manifest.files.some(file => file.path === ANALYSIS_PDF)) {
      problems.push({ key: 'analysis-pdf', path: ANALYSIS_PDF, numbers: [], status: 'stale', reason: '解析 PDF 不是按现在的讲评出的' })
    }
  }
  return { problems, groups, withoutContract }
}

export function lectureProblemText(problems) {
  return problems.map(problem => `- ${problem.key === 'analysis-pdf' ? '解析 PDF' : label(problem)}：${problem.reason}`).join('\n')
}

export function withoutContractText(entries) {
  return entries.map(({ slotId, numbers, reason }) => `- ${slotId}（${numbersLabel(numbers)}）：${reason}`).join('\n')
}

// A paper reopened for text edits must not carry lectures written on the old text into the next build.
export function uninstallLectures({ paperDir, fast, retain }) {
  const receipt = readLectureInstall(fast)
  if (!receipt) return []
  const removed = receipt.groups.filter(({ key }) => key !== LISTENING_KEY).map(({ path: file }) => file)
  for (const file of removed) retain(path.join(paperDir, file))
  retain(path.join(fast, LECTURE_INSTALL_FILE))
  return removed
}

// After a redo seals a new Candidate, a group whose request is unchanged keeps its written draft.
export function carryLectureDrafts({ previous, work }) {
  const from = path.join(previous, 'requests')
  if (!existsSync(from)) return []
  const carried = []
  for (const name of readdirSync(path.join(work, 'requests')).filter(file => file.endsWith('.request.json'))) {
    const oldRequest = path.join(from, name)
    if (!existsSync(oldRequest)) continue
    const before = readJson(oldRequest)
    const after = readJson(path.join(work, 'requests', name))
    const oldDraft = path.join(previous, 'drafts', path.basename(before.draftPath))
    if (lectureRequestDigest(before) !== lectureRequestDigest(after)
      || digestJson(before.outputContract ?? null) !== digestJson(after.outputContract ?? null)
      || !existsSync(oldDraft) || existsSync(after.draftPath)
      || readFileSync(oldDraft, 'utf8').includes(before.baseRevisionId)) continue
    copyFileSync(oldDraft, after.draftPath)
    carried.push(after.group)
  }
  // Reviews are bound to draft bytes, so they stay valid exactly for the carried drafts.
  const review = path.join(previous, 'review')
  if (carried.length && existsSync(review)) {
    mkdirSync(path.join(work, 'review'), { recursive: true })
    // A reviewer may leave a folder of its own notes here; only the files belong to the review.
    for (const entry of readdirSync(review, { withFileTypes: true })) {
      if (entry.isFile()) copyFileSync(path.join(review, entry.name), path.join(work, 'review', entry.name))
    }
  }
  return carried
}
