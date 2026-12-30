#!/usr/bin/env node
// Local rendering only. Does not submit, approve or publish a Review.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { readExamDate } from '../../shared/examDate.mjs'
import { buildNck1ProductRefreshProjection, reviewBundleFilePaths } from '../../server/import-review/revisionProjection.mjs'
import { buildLocalReviewProjection, hydratedEvidenceBase } from './review.mjs'
import { renderReviewFixedEdition, renderReviewPdfProduct } from '../../server/import-review/reviewPagination.mjs'
import { PRODUCT_MANIFEST, productInputDigest, readFrozenProducts } from '../../server/paper-import/frozenProducts.mjs'
import { ABSENT_BY_EXAM_DESIGN, ANALYSIS_PDF_EDITION, NO_LISTENING_PRODUCT_SCHEMA, productFiles, sourceProductEditions } from '../../server/paper-import/pdfProductSet.mjs'
import { PAPER_PAGINATION_PLAN_FILE_NAME, productPageLimitsForPlan, productPlanAuthorization, productPlanVersion, validatePaperPaginationPlan } from '../../server/paper-import/paginationPlan.mjs'
import { LARGE_PAGE_LIMIT_AUTHORIZATION, EXTENDED_PAGE_LIMIT_AUTHORIZATION } from '../../server/paper-import/pdfPageLimits.mjs'
import { studentProductPolicy } from '../../server/draft-paper/studentProductPdf.mjs'
import { renderCompanionAnalysisPdf } from '../../server/exports/companionAnalysisRenderer.mjs'
import { buildPrintHtml } from '../../server/print-renderer.mjs'
import { closeChromiumPool } from '../../server/draft-paper/chromiumPool.mjs'
import { collectGarbage } from '../../server/paper-import/pdfUpgradePack.mjs'
import { analysisPdfDigest } from './lib-fast-products.mjs'
import { restSourceReferenceFigures } from './source-reference-figure-files.mjs'

const usage = 'Use freeze-products.mjs --paper-dir <local workspace> [--parallel | --replay-references-from-revision <revision id>]'

function currentInputDigest(rootDir, projection) {
  return productInputDigest(rootDir,
    reviewBundleFilePaths(rootDir, projection.candidate, hydratedEvidenceBase(rootDir)), projection.reviewedListening)
}

function selectedEditions(projection, listeningCount) {
  const editions = sourceProductEditions(projection.config, listeningCount)
  return analysisPdfDigest(projection) ? [...editions, ANALYSIS_PDF_EDITION] : editions
}

function renderBinding(rootDir, projection) {
  return `${currentInputDigest(rootDir, projection)} ${projection.analysisDigest ?? ''}`
}

async function renderProduct(projection, edition, output) {
  const result = edition === ANALYSIS_PDF_EDITION
    ? await renderCompanionAnalysisPdf(projection)
    : await renderReviewPdfProduct(projection, edition, buildPrintHtml)
  writeFileSync(output, result.pdfBytes, { flag: 'wx' })
  // Not a manifest fact: freeze() reports it apart, so a repair knows which saved plan to revise.
  if (result.strandedHeadingGroupIds?.length) strandedEditions.add(edition)
  // An edition without a saved plan moves its headings while planning: a repair compares pages before that.
  if (result.pageCountBeforeHeadings) pagesBeforeHeadings[edition] = result.pageCountBeforeHeadings
  // A heading+figure edition whose saved plan predates the rule, or which was just planned with it (BUB-688).
  if (result.headingFigureUnmarked || (result.mode === 'bounded_auto' && result.layout?.headingFigure)) headingFigureEditions.add(edition)
  return { sha256: sha256(result.pdfBytes), byteLength: result.pdfBytes.length, pageCount: result.pageCount }
}
const headingFigureEditions = new Set()
const strandedEditions = new Set()
const pagesBeforeHeadings = {}

// BUB-686: revise the saved plan of the named editions so that no section heading stays
// alone at the foot of a page, and no heading+figure pair pushes its passage to the next
// page (BUB-688). Writes pagination-plan.json, and into --before-dir the PDF each
// heading+figure edition would be without that rule; the caller freezes again and compares.
async function reviseHeadingPlans([dirFlag, dir, strandedFlag, strandedList, figureFlag, figureList, beforeFlag, beforeDir]) {
  if (dirFlag !== '--paper-dir' || strandedFlag !== '--stranded' || figureFlag !== '--heading-figure'
    || beforeFlag !== '--before-dir' || !beforeDir) throw new Error(usage)
  const [stranded, figures] = [strandedList, figureList].map(list => (list ?? '').split(',').filter(Boolean))
  const rootDir = path.resolve(dir)
  const projection = buildLocalReviewProjection(rootDir, { requireAnalyses: true })
  const plan = structuredClone(projection.paginationPlan)
  const slots = new Map(projection.paginationSlotBindings.map(({ groupId, slotId }) => [groupId, slotId]))
  const report = { revised: [], left: [], headingFigure: [], headingFigureLeft: [] }
  const keepBefore = (edition, before, after) => {
    writeFileSync(path.join(beforeDir, `${edition}.pdf`), before.pdfBytes)
    report.headingFigure.push({ edition, pageCount: { before: before.pageCountBeforeHeadings ?? before.pageCount, ...(after ? { after: after.pageCount } : {}) } })
  }
  for (const edition of new Set([...stranded, ...figures])) {
    if (!plan?.editions?.[edition]) {
      if (stranded.includes(edition)) report.left.push(edition)
      // Already planned with the rule: only the page count without it is missing.
      if (figures.includes(edition)) {
        try { keepBefore(edition, await renderReviewFixedEdition(projection, edition, buildPrintHtml, undefined, { headingFigure: false })) } catch (error) {
          // Nothing to compare with: the repair then expects the same page count.
          if (error.name !== 'TimeoutError' && !['PAPER_FIXED_PAGE_IMPOSSIBLE', 'RENDER_TIMEOUT'].includes(error.code)) throw error
          report.headingFigureLeft.push({ edition, reason: `没有对照页数：${error.message}` })
        }
      }
      continue
    }
    const result = await renderReviewFixedEdition(projection, edition, buildPrintHtml, undefined, { keepHeadings: true })
    if (result.headingFigureLeft) report.headingFigureLeft.push({ edition, reason: result.headingFigureLeft })
    if (result.strandedHeadingGroupIds?.length) report.left.push(edition)
    if (result.headingFigureReplay) keepBefore(edition, result.headingFigureReplay, result)
    else if (result.strandedHeadingGroupIds?.length || !stranded.includes(edition)) continue
    const before = plan.editions[edition].layout.answerBoxHeightsMm
    plan.editions[edition] = { ...plan.editions[edition], layout: result.layout,
      breakSlotIds: result.plannedBreakGroupIds.map(groupId => slots.get(groupId)) }
    report.revised.push({ edition, pageCount: result.pageCount, breakSlotIds: plan.editions[edition].breakSlotIds,
      answerBoxHeightsMm: { before, after: result.layout.answerBoxHeightsMm } })
  }
  if (report.revised.length) {
    const valid = validatePaperPaginationPlan(plan, { paperId: projection.paperId, sourceDigest: projection.sourceDigest,
      candidateDigest: projection.candidateDigest, slotBindings: projection.paginationSlotBindings,
      sourceHasListening: projection.paginationSlotBindings.some(slot => slot.familyContractId === 'listening') })
    writeFileSync(path.join(rootDir, PAPER_PAGINATION_PLAN_FILE_NAME), `${stableStringify(valid)}\n`)
  }
  console.log(JSON.stringify(report))
}

// BUB-138: plan one large edition again under the page ceiling declared for this paper, and save that
// plan with its authorization. Only a caller that saw the default ceiling fail asks for this.
async function planLargeEdition([dirFlag, dir, editionFlag, edition, limitFlag, limitText]) {
  const limit = Number(limitText)
  if (dirFlag !== '--paper-dir' || editionFlag !== '--edition' || limitFlag !== '--page-limit'
    || !['largeComplete', 'largeNoListening'].includes(edition)) throw new Error(usage)
  const rootDir = path.resolve(dir)
  const projection = buildLocalReviewProjection(rootDir, { requireAnalyses: true })
  const listeningCount = projection.paginationSlotBindings.filter(slot => slot.familyContractId === 'listening').length
  const pageLimits = { ...productPageLimitsForPlan(projection.paginationPlan), [`${edition}PageLimit`]: limit }
  const { targetPages, includeListening, omitCover } = studentProductPolicy(edition, listeningCount, pageLimits)
  const result = await renderReviewFixedEdition({ ...projection, paginationPlan: null }, edition, buildPrintHtml, undefined, pageLimits)
  const slots = new Map(projection.paginationSlotBindings.map(({ groupId, slotId }) => [groupId, slotId]))
  const editions = { ...projection.paginationPlan?.editions, [edition]: { targetPages, includeListening, omitCover, coverGapsPt: null,
    breakSlotIds: result.plannedBreakGroupIds.map(groupId => slots.get(groupId)), allowSplitOptionBank: false, layout: result.layout } }
  const schemaVersion = productPlanVersion(editions)
  const identity = { paperId: projection.paperId, sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest }
  const plan = validatePaperPaginationPlan({ schemaVersion, ...productPlanAuthorization(schemaVersion, editions), ...identity, editions },
    { ...identity, slotBindings: projection.paginationSlotBindings, sourceHasListening: listeningCount > 0 })
  writeFileSync(path.join(rootDir, PAPER_PAGINATION_PLAN_FILE_NAME), `${stableStringify(plan)}\n`)
  console.log(JSON.stringify({ edition, pageLimit: limit, pageCount: result.pageCount, authorization: plan.pageLimitAuthorization ?? null }))
}

// The resident Chromium pool renders serially within one process, so
// --parallel renders each product in its own child against the same inputs.
async function renderOne([edition, dirFlag, dir, outputFlag, output, digestFlag, inputDigest]) {
  if (dirFlag !== '--paper-dir' || outputFlag !== '--output' || digestFlag !== '--input-digest') throw new Error(usage)
  const rootDir = path.resolve(dir)
  const projection = buildLocalReviewProjection(rootDir, { requireAnalyses: true })
  const listeningCount = projection.paginationSlotBindings.filter(entry => entry.familyContractId === 'listening').length
  if (!selectedEditions(projection, listeningCount).includes(edition)) throw new Error(usage)
  if (renderBinding(rootDir, projection) !== inputDigest) throw new Error('生成期间输入改变')
  const rendered = await renderProduct(projection, edition, output)
  console.log(JSON.stringify({ ...rendered, ...(strandedEditions.has(edition) ? { strandedHeadings: true } : {}),
    ...(headingFigureEditions.has(edition) ? { headingFigure: true } : {}),
    ...(pagesBeforeHeadings[edition] ? { pageCountBeforeHeadings: pagesBeforeHeadings[edition] } : {}) }))
}

function renderInChild(rootDir, edition, output, inputDigest) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--render-one', edition,
      '--paper-dir', rootDir, '--output', output, '--input-digest', inputDigest], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`${edition}: ${stderr.trim() || `exit ${code}`}`))
      else {
        const { strandedHeadings, headingFigure, pageCountBeforeHeadings, ...rendered } = JSON.parse(stdout.trim().split('\n').pop())
        if (strandedHeadings) strandedEditions.add(edition)
        if (headingFigure) headingFigureEditions.add(edition)
        if (pageCountBeforeHeadings) pagesBeforeHeadings[edition] = pageCountBeforeHeadings
        resolve(rendered)
      }
    })
  })
}

async function freeze(args) {
  const parallel = args.length === 3 && args[2] === '--parallel'
  const replayReferencesFromRevisionId = args.length === 4 && args[2] === '--replay-references-from-revision'
    && /^rev-[a-z0-9-]+$/iu.test(args[3]) ? args[3] : null
  if ((args.length !== 2 && !parallel && !replayReferencesFromRevisionId) || args[0] !== '--paper-dir') throw new Error(usage)
  const rootDir = path.resolve(args[1])
  // BUB-493: products bind the stored sidecar bytes, so figures rest first.
  restSourceReferenceFigures(rootDir)
  const productsDir = path.join(rootDir, 'products')
  const refreshing = existsSync(productsDir)
  if (replayReferencesFromRevisionId && !refreshing) throw new Error('回放历史源参考需要已有 PDF 产品')
  const project = () => refreshing
    ? buildNck1ProductRefreshProjection(rootDir, { requireAnalyses: true, replayReferencesFromRevisionId }, hydratedEvidenceBase(rootDir))
    : buildLocalReviewProjection(rootDir, { requireAnalyses: true })
  let projection = project()
  const { config, paperId, paperName } = projection
  const existing = projection.frozenProducts
  if (refreshing && (!existing || !projection.analysisDigest)) throw new Error('已有产品目录，缺少可复用清单或同版讲评')
  // Its student PDFs print an earlier text (BUB-766): refreshing the lecture alone would keep them behind.
  if (existing?.manifest.behind) throw new Error('这一版的 PDF 落后于正文，先删掉 products/ 整套重出')
  const analysisDigest = analysisPdfDigest(projection)
  const examDate = readExamDate(projection.config.provenance, { required: true })
  const pageLimits = productPageLimitsForPlan(projection.paginationPlan)
  const { economyPageLimit } = pageLimits
  const extendedLarge = projection.paginationPlan?.schemaVersion === 'paper-pagination-plan-v6'
  const listeningCount = projection.paginationSlotBindings.filter(entry => entry.familyContractId === 'listening').length
  const selectedFiles = productFiles(selectedEditions(projection, listeningCount))
  const inputDigest = currentInputDigest(rootDir, projection)
  const binding = `${inputDigest} ${projection.analysisDigest ?? ''}`
  const staging = path.join(rootDir, `.products-${randomUUID()}`)
  mkdirSync(path.join(staging, 'products'), { recursive: true })
  const files = []
  if (existing) {
    for (const file of existing.manifest.files.filter(file => file.path !== `products/${ANALYSIS_PDF_EDITION}.pdf`)) {
      writeFileSync(path.join(staging, file.path), existing.bytes[file.path], { flag: 'wx' })
      files.push(file)
    }
    if (analysisDigest) {
      const [file] = productFiles([ANALYSIS_PDF_EDITION])
      files.push({ ...file, ...await renderProduct(projection, ANALYSIS_PDF_EDITION, path.join(staging, file.path)) })
    }
  } else if (parallel && process.env.EQB_FREEZE_PARALLEL !== '1') {
    // Each child reads the paper itself. Holding it here too kept over 100 MB for as long as they print (BUB-767).
    projection = null
    collectGarbage()
    const results = await Promise.all(selectedFiles.map(file =>
      renderInChild(rootDir, path.basename(file.path, '.pdf'), path.join(staging, file.path), binding)))
    selectedFiles.forEach((file, index) => files.push({ ...file, ...results[index] }))
  } else {
    // On the server the site shares the memory: EQB_FREEZE_PARALLEL=1 (the only value there is) prints one at a time, all in this process.
    // A child for each edition would check the paper against its scanned pages again first, 30 seconds a time there (BUB-767).
    for (const file of selectedFiles) {
      const edition = path.basename(file.path, '.pdf')
      try { files.push({ ...file, ...await renderProduct(projection, edition, path.join(staging, file.path)) }) } catch (error) {
        throw parallel ? new Error(`${edition}: ${error.message}`, { cause: error }) : error
      }
      collectGarbage()
    }
    // The paper is read once more below: the browser is not needed for that.
    await closeChromiumPool()
  }
  const current = project()
  if (renderBinding(rootDir, current) !== binding || current.frozenProducts?.digest !== existing?.digest) {
    throw new Error(`生成期间输入改变；保留失败产物 ${staging}`)
  }
  const noListening = config.listening === ABSENT_BY_EXAM_DESIGN
  const manifest = existing ? { ...existing.manifest, inputDigest, analysisDigest, files }
    : { schemaVersion: extendedLarge ? 'paper-pdf-products-v4' : noListening ? NO_LISTENING_PRODUCT_SCHEMA : economyPageLimit === 9 ? 'paper-pdf-products-v2' : 'paper-pdf-products-v1',
    ...(extendedLarge ? { pageLimits, pageLimitAuthorization: (pageLimits.largeCompletePageLimit === 14
      || pageLimits.largeNoListeningPageLimit === 12 || pageLimits.economyPageLimit === 10
        ? EXTENDED_PAGE_LIMIT_AUTHORIZATION : LARGE_PAGE_LIMIT_AUTHORIZATION),
      ...(noListening ? { listening: ABSENT_BY_EXAM_DESIGN } : {}) } : noListening ? { listening: ABSENT_BY_EXAM_DESIGN, economyPageLimit } : economyPageLimit === 9 ? { economyPageLimit } : {}), paperId,
    paperName, examDate, inputDigest,
    analysisDigest, files }
  writeFileSync(path.join(staging, PRODUCT_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
  readFrozenProducts(staging, { inputDigest, analysisDigest, ...pageLimits, config, listeningCount, required: true })
  const previousDir = path.join(staging, 'previous-products')
  if (existing) renameSync(productsDir, previousDir)
  try {
    renameSync(path.join(staging, 'products'), productsDir)
  } catch (error) {
    if (existing) renameSync(previousDir, productsDir)
    throw error
  }
  if (existing) {
    const originalFiles = new Set(Object.keys(existing.bytes).map(file => path.basename(file)))
    if (readdirSync(previousDir).every(file => originalFiles.has(file))) {
      for (const file of originalFiles) unlinkSync(path.join(previousDir, file))
      rmdirSync(previousDir)
    } else {
      console.warn(`旧产品目录含额外文件，已保留在 ${previousDir}`)
    }
  }
  if (!existsSync(previousDir)) rmdirSync(staging)
  console.log(JSON.stringify({ status: 'local_products_frozen', paperId, files,
    ...(strandedEditions.size ? { strandedHeadingEditions: selectedFiles.map(file => path.basename(file.path, '.pdf')).filter(edition => strandedEditions.has(edition)) } : {}),
    ...(headingFigureEditions.size ? { headingFigureEditions: [...headingFigureEditions] } : {}),
    ...(Object.keys(pagesBeforeHeadings).length ? { pagesBeforeHeadings } : {}),
    review: 'not_submitted', publication: null }))
}

try {
  const args = process.argv.slice(2)
  if (args[0] === '--render-one') await renderOne(args.slice(1))
  else if (args[0] === '--keep-headings') await reviseHeadingPlans(args.slice(1))
  else if (args[0] === '--plan-large') await planLargeEdition(args.slice(1))
  else await freeze(args)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  await closeChromiumPool()
}
