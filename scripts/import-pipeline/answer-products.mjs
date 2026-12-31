#!/usr/bin/env node
// Offline capture/layout lane only. No Review, DB, promotion or production API.
import { existsSync, mkdirSync, readFileSync, writeFileSync, linkSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { hydratedEvidenceBase, importLocalReviewCandidate, withLocalReviewEvidence } from './review.mjs'
import { sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import {
  prepareSourceReferences, SOURCE_REFERENCES_FILE, sourceReferencesSchema,
  sourceReferenceBlocks, structuredSourceReferencesSchema, figureSourceReferencesSchema, scoringFigureSourceReferencesSchema,
  exclusionSourceReferencesSchema, currentSourceReferencesSchema, cellContinuationSourceReferencesSchema,
  detachSidecarFigures, hydrateSourceReferenceFigures,
} from '../../server/paper-import/sourceReferences.mjs'
import { directoryFigureReader } from './source-reference-figure-files.mjs'
import { assertSourceReferenceAdmission } from '../../server/paper-import/sourceReferenceAdmission.mjs'
import { loadReferenceOcrSourceBytes } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { wholeDocumentAbsenceSubject, WHOLE_DOCUMENT_ABSENCE_KIND } from '../../server/paper-import/sourceReferenceWholeDocumentAbsence.mjs'
import { prepareSourceReferenceCellContinuations, refreshSourceReferenceCellContinuations } from '../../server/paper-import/sourceReferenceCellContinuation.mjs'
import { buildAnswerOnlyHtml } from '../../server/answer-renderer.mjs'
import { compileNck1MaterializationCandidatePreview } from '../../shared/paper-canonical/compiler.mjs'
import { renderPaginatedPaper } from '../../server/draft-paper/paginationRenderer.mjs'
import { closeChromiumPool } from '../../server/draft-paper/chromiumPool.mjs'

function option(name) {
  const index = process.argv.indexOf(name)
  const value = index < 0 ? null : process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} is required`)
  return path.resolve(value)
}

function writeNew(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, value, { flag: 'wx' })
}
function writeFinalized(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  try {
    writeFileSync(temporary, value, { flag: 'wx' })
    linkSync(temporary, filePath)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}

const normalize = value => value.replace(/\s+/gu, ' ').trim()

let activeQaOutput = null
try {
  const command = process.argv[2]
  if (!['prepare', 'finalize', 'verify', 'qa'].includes(command)) throw new Error('Use prepare|finalize|verify|qa --paper-dir <workspace>')
  const paperDir = option('--paper-dir')
  const loaded = loadNck1ReviewSource(paperDir)
  if (loaded.analyzedPackage) throw new Error('This capture lane requires raw-source materialization')
  const referencePath = command === 'prepare' ? path.join(paperDir, SOURCE_REFERENCES_FILE)
    : option(command === 'finalize' ? '--input' : '--references')
  const referenceBytes = existsSync(referencePath) ? readFileSync(referencePath) : null
  // BUB-493: a finalized sidecar's figures rest beside it, named by SHA.
  const readFigureFile = directoryFigureReader(path.dirname(referencePath))
  let sourceReferences = referenceBytes ? JSON.parse(referenceBytes.toString('utf8')) : null
  const imported = importLocalReviewCandidate(paperDir, loaded,
    command === 'prepare' && hydratedEvidenceBase(paperDir) ? null : sourceReferences?.candidateDigest)
  if (!imported.candidate || imported.issues.length) throw new Error(`Invalid source candidate: ${imported.issues[0]?.code}`)
  const binding = {
    authorityRef: imported.candidate.authority,
    materialization: loaded.materialization,
    sourceDigest: imported.candidate.source.sha256,
    candidateDigest: imported.candidate.candidateDigest,
    sourceDocuments: loaded.sourceInput.documents,
  }
  const output = command === 'verify' ? null : option('--output')
  if (command === 'finalize' && process.argv.includes('--unofficial-essays')) {
    const samples = JSON.parse(readFileSync(option('--unofficial-essays'), 'utf8'))
    if (!Array.isArray(samples) || !samples.length) throw new Error('Unofficial essays require a nonempty taskType/paragraphs array')
    if (sourceReferences.schemaVersion !== 'source-references-v7') {
      sourceReferences.sourceSchemaVersion = sourceReferences.schemaVersion
      sourceReferences.schemaVersion = 'source-references-v7'
    }
    for (const [index, sample] of samples.entries()) {
      const group = sourceReferences.groups.find(group => group.taskType === sample.taskType)
      if (!group) throw new Error(`Unknown writing task: ${sample.taskType}`)
      const referenceId = `unofficial:${group.groupId}:${index + 1}`
      group.essays.entries.push({ referenceId, provenance: 'unofficial',
        paragraphs: sample.paragraphs.map((paragraph, n) => ({
          ...paragraph, paragraphId: `${referenceId}:p${n + 1}`,
        })) })
    }
  }
  if (command === 'prepare') {
    const structuredScoring = process.argv.includes('--structured-scoring')
    const figures = process.argv.includes('--figures')
    const scoringFigures = process.argv.includes('--scoring-figures')
    const figureExclusions = process.argv.includes('--figure-exclusions')
    const template = prepareSourceReferences({ ...binding, structuredScoring })
    if (figures) template.schemaVersion = 'source-references-v3'
    if (scoringFigures) template.schemaVersion = 'source-references-v4'
    if (figureExclusions) { template.schemaVersion = 'source-references-v5'; template.figureExclusions = [] }
    let absenceRequest, cellRequest
    const cellSelectors = process.argv.includes('--adjacent-cell-continuations')
    const cellSidecar = process.argv.includes('--adjacent-cell-sidecar')
    if (cellSelectors || cellSidecar) {
      if (cellSelectors && cellSidecar || figures || scoringFigures || figureExclusions
        || process.argv.includes('--whole-document-writing-absence')) throw new Error('Cell continuation cannot combine figures, exclusions or absence')
      const input = { ...binding, sourceInput: loaded.sourceInput }
      const prepared = withLocalReviewEvidence(paperDir, () => cellSidecar
        ? refreshSourceReferenceCellContinuations(input, JSON.parse(readFileSync(option('--adjacent-cell-sidecar'), 'utf8')))
        : prepareSourceReferenceCellContinuations(input, JSON.parse(readFileSync(option('--adjacent-cell-continuations'), 'utf8'))))
      cellRequest = { proposal: prepared.sidecar, requests: prepared.requests,
        status: prepared.pending === false ? 'review_record_retained' : 'awaiting_independent_source_page_review' }
    }
    if (process.argv.includes('--whole-document-writing-absence')) {
      const index = process.argv.indexOf('--author-session-id')
      const authorSessionId = index < 0 ? null : process.argv[index + 1]
      if (!authorSessionId || authorSessionId.startsWith('--')) throw new Error('Actual --author-session-id is required')
      if (structuredScoring || figures || scoringFigures || figureExclusions) throw new Error('Whole absence requires v1 capture')
      const document = loaded.materialization.documents.find(doc => doc.role === 'official_answers')
      const ocr = loaded.sourceInput.ocrSourceBytes
      if (!document || !ocr?.evidenceBytes || !ocr?.confirmationBytes) throw new Error('Whole absence requires OCR-backed official answer PDF')
      const evidence = JSON.parse(Buffer.from(ocr.evidenceBytes).toString('utf8'))
      const proposal = structuredClone(template)
      for (const group of proposal.groups) for (const kind of ['essays', 'scoring']) {
        group[kind] = { state: 'not_supplied', entries: [], evidence: Array.from({ length: document.pageCount }, (_, i) => ({
          documentSha256: document.sha256, locator: { kind: 'page_region', documentId: document.documentId,
            page: i + 1, region: { x: 0, y: 0, width: 1, height: 1 } },
        })) }
      }
      proposal.wholeDocumentWritingAbsence = { kind: WHOLE_DOCUMENT_ABSENCE_KIND, sourceSetDigest: evidence.sourceSetDigest,
        evidenceSha256: sha256(ocr.evidenceBytes), confirmationSha256: sha256(ocr.confirmationBytes), authorSessionId, review: null }
      const { subject, subjectDigest } = withLocalReviewEvidence(paperDir, () =>
        wholeDocumentAbsenceSubject({ sidecar: proposal, ...binding, sourceInput: loaded.sourceInput, requireReview: false }))
      absenceRequest = { proposal, subject, subjectDigest, review: null }
    }
    writeNew(output, `${JSON.stringify({
      schemaVersion: 'source-references-request-v1',
      outputSchema: currentSourceReferencesSchema,
      schemaDependencies: [sourceReferencesSchema, structuredSourceReferencesSchema, figureSourceReferencesSchema,
        scoringFigureSourceReferencesSchema, exclusionSourceReferencesSchema, cellContinuationSourceReferencesSchema],
      sourceDocuments: loaded.manifest.documents,
      instructions: 'Capture all source essays/labels/paragraphs and scoring references. Keep scoring paragraphs and tables in source order; each table cell needs its exact source locator and text, including empty cells. Do not flatten tables into essays or invent merged-cell structure. Source text only; no AI writing, summaries or legacy modelAnswer conversion. Review every answer-bearing document before declaring not_supplied. Keep unprocessed when incomplete. This is local capture, not Review/publication or source-fidelity approval.',
      template, ...(absenceRequest ? { wholeDocumentWritingAbsenceRequest: absenceRequest } : {}),
      ...(cellRequest ? { adjacentPageCellContinuationRequest: cellRequest } : {}),
    }, null, 2)}\n`)
    console.log(JSON.stringify({ status: 'local_capture_prepared', output, paperId: loaded.materialization.paperId }))
  } else {
    const onWarning = message => console.warn(`${loaded.materialization.paperId}: ${message}`)
    const skippedScoringFigures = withLocalReviewEvidence(paperDir, () => assertSourceReferenceAdmission({ ...binding, sidecar: sourceReferences, sourceInput: loaded.sourceInput,
      onWarning, readFigureFile,
      referenceSourceManifest: loaded.manifest,
      referenceOcrSourceBytes: loadReferenceOcrSourceBytes(paperDir, {
        producerVersion: sourceReferences?.producerVersion, canonicalOcrSourceBytes: loaded.sourceInput.ocrSourceBytes,
      }) }))
    if (command === 'verify') {
      console.log(JSON.stringify({ status: 'local_capture_verified', paperId: loaded.materialization.paperId,
        sourceReferencesDigest: sha256(referenceBytes) }))
    } else if (command === 'finalize') {
      // Storage rules S1/S2: current-producer figures leave the JSON as
      // source-references/figures/<sha>.png beside it (content-addressed, so an
      // existing identical file is kept).
      const { sidecar: finalized, files } = detachSidecarFigures(sourceReferences, readFigureFile)
      for (const [relative, bytes] of Object.entries(files)) {
        const target = path.join(path.dirname(output), relative)
        if (existsSync(target) && !readFileSync(target).equals(bytes)) throw new Error(`Figure file ${relative} exists with other bytes`)
        if (!existsSync(target)) writeFinalized(target, bytes)
      }
      writeFinalized(output, `${stableStringify(finalized)}\n`)
      const readBack = hydrateSourceReferenceFigures(JSON.parse(readFileSync(output, 'utf8')), directoryFigureReader(path.dirname(output)))
      if (stableStringify(readBack) !== stableStringify(hydrateSourceReferenceFigures(sourceReferences, readFigureFile))) {
        throw new Error('Finalized source references do not read back to the admitted sidecar')
      }
      console.log(JSON.stringify({ status: 'local_capture_finalized', output, sourceReferencesDigest: sha256(readFileSync(output)), sourceFidelity: 'native_docx_paragraphs_replayed_pdf_text_requires_source_review' }))
    } else {
      if (existsSync(output)) throw new Error('QA output must be a new directory; preserve previous evidence')
      const includeScoring = process.argv.includes('--include-scoring')
      const html = buildAnswerOnlyHtml({ ...binding, sourceReferences: hydrateSourceReferenceFigures(sourceReferences, readFigureFile),
        answerCorrections: loaded.answerCorrections,
        ...(['zhejiang-legacy', 'national-legacy'].includes(loaded.materialization.profileId)
          ? { canonicalPlan: withLocalReviewEvidence(paperDir, () =>
              compileNck1MaterializationCandidatePreview(imported.candidate)).compilation?.artifacts?.canonicalPaper?.paperPlan } : {}),
        paperName: loaded.config.provenance.paperName, includeScoring, onWarning, skippedScoringFigures })
      mkdirSync(output, { recursive: true })
      activeQaOutput = output
      writeNew(path.join(output, 'answerOnly.html'), html)
      const rendered = await renderPaginatedPaper(html, { inspect: async page => page.evaluate(() => {
        const pages = [...document.querySelectorAll('.pagedjs_page_content')]
        const collect = selector => pages.flatMap(page => [...page.querySelectorAll(selector)])
        // Fragment boundaries can be inside a hyphenated word. Preserve the
        // original text nodes and explicit BRs; innerText adds visual breaks.
        const text = node => node.nodeType === Node.TEXT_NODE ? node.textContent
          : node.nodeName === 'BR' ? '\n' : [...node.childNodes].map(text).join('')
        const texts = (selector, attribute) => collect(selector).reduce((result, node) => {
          const id = node.getAttribute(attribute)
          result[id] = (result[id] || '') + text(node)
          return result
        }, {})
        const transcripts = collect('[data-transcript-segment] .transcript').reduce((result, node) => {
          const id = node.closest('[data-transcript-segment]').dataset.transcriptSegment
          result[id] = (result[id] || '') + text(node)
          return result
        }, {})
        const firstPage = document.querySelector('.pagedjs_page').getBoundingClientRect()
        const area = document.querySelector('.pagedjs_area').getBoundingClientRect()
        const style = selector => {
          const css = getComputedStyle(collect(selector)[0])
          return { fontSize: parseFloat(css.fontSize), lineHeight: parseFloat(css.lineHeight), align: css.textAlign }
        }
        const nameBox = collect('.paper-name')[0].getBoundingClientRect()
        const subjectBox = collect('h1')[0].getBoundingClientRect()
        const textOutsidePage = pages.flatMap(page => {
          const area = page.closest('.pagedjs_page').querySelector('.pagedjs_area').getBoundingClientRect()
          const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
          const range = document.createRange()
          const failures = []
          while (walker.nextNode()) {
            if (!walker.currentNode.textContent.trim()) continue
            range.selectNodeContents(walker.currentNode)
            if ([...range.getClientRects()].some(rect => rect.width && rect.height
              && (rect.top < area.top - 1 || rect.bottom > area.bottom + 1
                || rect.left < area.left - 1 || rect.right > area.right + 1))) failures.push(true)
          }
          return failures
        }).length
        return {
          geometry: { width: firstPage.width, height: firstPage.height,
            top: area.top - firstPage.top, left: area.left - firstPage.left,
            right: firstPage.right - area.right, bottom: firstPage.bottom - area.bottom,
            headingGap: subjectBox.top - nameBox.bottom },
          typography: { paperName: style('.paper-name'), subject: style('h1'), body: style('td') },
          keys: collect('[data-answer-number]').map(node => ({ number: Number(node.dataset.answerNumber), text: text(node) })),
          ranges: collect('[data-answer-range]').map(node => ({ range: node.dataset.answerRange,
            numbers: [...node.querySelectorAll('[data-answer-number]')].map(answer => Number(answer.dataset.answerNumber)) })),
          grammarRows: collect('.answer-keys--5 tr').map(row => [...row.querySelectorAll('[data-answer-number]')]
            .map(answer => Number(answer.dataset.answerNumber))),
          paragraphs: texts('[data-reference-paragraph]', 'data-reference-paragraph'),
          figures: collect('[data-reference-figure]').map(node => ({ id: node.dataset.referenceFigure,
            loaded: node.querySelector('img').complete && node.querySelector('img').naturalWidth > 0 })),
          cells: texts('[data-reference-cell]', 'data-reference-cell'),
          referenceBlocks: [...new Set(collect('[data-reference-paragraph],[data-reference-table],[data-reference-figure]')
            .map(node => node.dataset.referenceParagraph ?? node.dataset.referenceTable ?? node.dataset.referenceFigure))],
          tableRows: collect('[data-reference-table] tr').map(row => ({
            tableId: row.closest('[data-reference-table]').dataset.referenceTable,
            cells: [...row.querySelectorAll('[data-reference-cell]')].map(cell => cell.dataset.referenceCell),
          })),
          labels: texts('[data-reference-label]', 'data-reference-label'),
          transcripts,
          horizontalOverflow: collect('td,p,h1,h2,h3').filter(node => node.scrollWidth > node.clientWidth + 1).length,
          textOutsidePage,
        }
      }) })
      writeNew(path.join(output, 'answerOnly-screen.html'), rendered.paginatedHtml)
      writeNew(path.join(output, 'answerOnly.pdf'), rendered.pdfBytes)
      const geometry = rendered.inspection.geometry
      if (Object.entries({ width: 210, height: 297, top: 21, left: 20, right: 20, bottom: 24 })
        .some(([key, mm]) => Math.abs(geometry[key] - mm * 96 / 25.4) > 1)) {
        throw new Error(`Rendered page is not the A4 answer geometry: ${JSON.stringify(geometry)}`)
      }
      const { paperName, subject, body } = rendered.inspection.typography
      if (Math.abs(paperName.fontSize - 24) > 0.1 || paperName.lineHeight !== 36 || paperName.align !== 'center'
        || Math.abs(subject.fontSize - 20 * 96 / 72) > 0.1 || subject.align !== 'center'
        || body.fontSize !== 16 || body.lineHeight !== 26 || Math.abs(geometry.headingGap - 8 * 96 / 72) > 0.1) {
        throw new Error('Rendered answer typography is not the selected layout draft')
      }
      const effective = projectEffectiveAnswers(binding.materialization, loaded.answerCorrections)
      const listening = effective.listening
      const expectedKeys = [
        ...(listening.state === 'captured' ? listening.answers : []),
        ...effective.answers,
      ].sort((a, b) => a.canonicalNumber - b.canonicalNumber)
      if (rendered.inspection.keys.length !== expectedKeys.length
        || expectedKeys.some((answer, index) => rendered.inspection.keys[index].number !== answer.canonicalNumber
          || normalize(rendered.inspection.keys[index].text) !== normalize(answer.value))) {
        throw new Error('Rendered answers differ from effective values, coverage or order')
      }
      const ranges = [
        ...(listening.state === 'captured' ? [[1, 5], [6, 10], [11, 15], [16, 20]] : []),
        [21, 23], [24, 27], [28, 31], [32, 35], [36, 40], [41, 45], [46, 50], [51, 55],
      ].map(([first, last]) => ({ range: `${first}-${last}`, numbers: Array.from({ length: last - first + 1 }, (_, i) => first + i) }))
      if (JSON.stringify(rendered.inspection.ranges) !== JSON.stringify(ranges)
        || JSON.stringify(rendered.inspection.grammarRows) !== JSON.stringify([[56, 57, 58, 59, 60], [61, 62, 63, 64, 65]])) {
        throw new Error('Rendered answer ranges or five-column grammar rows disagree with the reference format')
      }
      const referenceBlocks = []
      const tableRows = []
      // Match the document's section order: all essays, then optional scoring.
      for (const kind of includeScoring ? ['essays', 'scoring'] : ['essays']) {
        for (const writingGroup of binding.materialization.groups.filter(group => group.writingTask)) {
          const group = sourceReferences.groups.find(group => group.groupId === writingGroup.groupId)
          for (const entry of group[kind].entries) {
            const expectedLabel = entry.provenance === 'unofficial' ? '非官方参考范文' : entry.sourceLabel
            if (expectedLabel !== null
              && normalize(rendered.inspection.labels[entry.referenceId] || '') !== normalize(expectedLabel)) {
              throw new Error(`Rendered source label changed: ${entry.referenceId}`)
            }
            for (const block of sourceReferenceBlocks(entry)) {
              if (block.kind === 'figure' && skippedScoringFigures?.has(block.figureId)) continue
              referenceBlocks.push(block.kind === 'figure' ? block.figureId : block.kind === 'table' ? block.tableId : block.paragraph.paragraphId)
              if (block.kind === 'figure') {
                if (!rendered.inspection.figures.some(item => item.id === block.figureId && item.loaded)) {
                  throw new Error(`Rendered scoring figure missing: ${block.figureId}`)
                }
                continue
              }
              if (block.kind === 'table') {
                for (const row of block.rows) {
                  tableRows.push({ tableId: block.tableId, cells: row.map(cell => cell.cellId) })
                  for (const cell of row) {
                    if (!(cell.cellId in rendered.inspection.cells)
                      || normalize(rendered.inspection.cells[cell.cellId]) !== normalize(cell.text)) {
                      throw new Error(`Rendered source cell changed: ${cell.cellId}`)
                    }
                  }
                }
              } else {
                const { paragraph } = block
                for (const figure of (entry.figures ?? []).filter(figure => figure.afterParagraphId === paragraph.paragraphId)) {
                  referenceBlocks.push(figure.figureId)
                  if (!rendered.inspection.figures.some(item => item.id === figure.figureId && item.loaded)) {
                    throw new Error(`Rendered essay figure missing: ${figure.figureId}`)
                  }
                }
                if (normalize(rendered.inspection.paragraphs[paragraph.paragraphId] || '') !== normalize(paragraph.text)) {
                  throw new Error(`Rendered source paragraph changed: ${paragraph.paragraphId}`)
                }
              }
            }
          }
        }
      }
      if (JSON.stringify(rendered.inspection.referenceBlocks) !== JSON.stringify(referenceBlocks)
        || JSON.stringify(rendered.inspection.tableRows) !== JSON.stringify(tableRows)) {
        throw new Error('Rendered source block order or scoring table rows changed')
      }
      if (listening.state === 'captured') {
        for (const segment of listening.transcript) {
          if (normalize(rendered.inspection.transcripts[segment.segmentId] || '') !== normalize(segment.text)) {
            throw new Error(`Rendered source transcript changed: ${segment.segmentId}; retained PDF/DOM at ${output}`)
          }
        }
      }
      if (rendered.inspection.horizontalOverflow) throw new Error('Answer booklet text overflows its columns')
      if (rendered.inspection.textOutsidePage) throw new Error('Answer booklet text exceeds the printable page area')
      const report = {
        status: 'local_layout_candidate', edition: 'answerOnly', layout: 'reference-v2',
        paperId: binding.materialization.paperId,
        sourceDigest: binding.sourceDigest, candidateDigest: binding.candidateDigest,
        sourceReferencesDigest: sha256(referenceBytes), materializationDigest: sourceReferences.materializationDigest,
        pdfSha256: sha256(rendered.pdfBytes), pageCount: rendered.pageCount,
        geometryPx: geometry, typographyPx: rendered.inspection.typography,
        includeScoring, inspectedAnswerNumbers: rendered.inspection.keys.map(key => key.number),
        inspectedAnswerRanges: rendered.inspection.ranges, grammarRows: rendered.inspection.grammarRows,
        inspectedReferenceParagraphs: Object.keys(rendered.inspection.paragraphs).length,
        inspectedReferenceCells: Object.keys(rendered.inspection.cells).length,
        inspectedTranscriptSegments: listening.state === 'captured' ? listening.transcript.length : 0,
        sourceFidelity: 'native_docx_paragraphs_replayed_pdf_text_requires_source_review',
        reviewRevision: null, publication: null,
      }
      writeNew(path.join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
      console.log(JSON.stringify({ ...report, output }))
    }
  }
} catch (error) {
  if (activeQaOutput) writeNew(path.join(activeQaOutput, 'failure-report.json'), `${JSON.stringify({
    status: 'failed_local_layout_candidate', error: error.message,
  }, null, 2)}\n`)
  console.error(error.message)
  process.exitCode = 1
} finally {
  await closeChromiumPool()
}
