import {
  loadCanonicalGrammarFillPrintChrome,
} from '../paper-canonical/grammarFillPrintSourceBinding.mjs'
import {
  buildCompanionAnalysisHtml,
  companionAnalysisFileName,
  loadCompanionAnalysisSource,
} from './companionAnalysisRenderer.mjs'

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required`)
  }

  return value.trim()
}

function optionalString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function requiredEnum(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`${label} is invalid`)
  }

  return value
}

function safeFileTitle(value) {
  return String(value || '').replace(/[\\/:*?"<>|]/gu, '-').trim()
}

function sendBinary(response, { body, fileName, outputPath, contentType }) {
  response.writeHead(200, {
    'access-control-allow-origin': 'http://127.0.0.1:5173',
    'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-expose-headers': 'content-disposition, x-file-name, x-output-path',
    'content-disposition': `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'content-type': contentType,
    'x-file-name': encodeURIComponent(fileName),
    'x-output-path': encodeURIComponent(outputPath),
  })
  response.end(body)
}

function sendPdf(response, body, fileName, outputPath) {
  sendBinary(response, {
    body,
    fileName,
    outputPath,
    contentType: 'application/pdf',
  })
}

function resolveExportItems(input, getQuestionGroupDetail) {
  const items = Array.isArray(input.items) ? input.items : []

  if (items.length === 0) {
    throw new Error('items are required')
  }

  return items.map((item) => {
    const itemInput = item && typeof item === 'object' ? item : {}
    const questionGroupId = requiredString(itemInput.questionGroupId, 'questionGroupId')
    const detail = getQuestionGroupDetail(questionGroupId)

    if (!detail) {
      throw new Error(`questionGroupId not found: ${questionGroupId}`)
    }

    return {
      detail,
      note: optionalString(itemInput.note),
      score: Math.max(0, Number.isFinite(Number(itemInput.score)) ? Number(itemInput.score) : detail.defaultScore),
      sectionTitle: optionalString(itemInput.sectionTitle),
    }
  })
}

function normalizedQuestionNumberStart(input) {
  return Number.isInteger(Number(input.questionNumberStart)) && Number(input.questionNumberStart) >= 1
    ? Number(input.questionNumberStart)
    : 1
}

// 2026-12-09 (体检 S5/B6): the Vivliostyle-CLI PDF exports (exportPrintPdf,
// exportCompanionAnalysisPdf) were removed with @vivliostyle/cli, the source of
// most of the server's npm audit alerts. No route called them: print/paper PDFs
// come from the draft-paper Paged.js + Chromium pipeline, and the companion
// analysis export route answers 410.
export function createExportImplementation({
  rootDir,
  getQuestionGroupDetail,
  buildPrintHtml,
  // Picks the <img> URL scheme for Print HTML: web-relative paths by default,
  // same-directory file names with imageMode 'file'.
  paperAssetsDir = null,
  resolveCanonicalConsumption = null,
}) {
  if (typeof getQuestionGroupDetail !== 'function') {
    throw new Error('getQuestionGroupDetail is required')
  }
  if (typeof buildPrintHtml !== 'function') {
    throw new Error('buildPrintHtml is required')
  }
  // figure-render cut: `imageMode` is an internal option (never taken from
  // `input`, so it isn't attacker/caller controllable over the public
  // export HTTP input) — 'web' (default) for the browser-rendered preview
  // route, 'file' for a caller that prints the HTML from a tempdir. See
  // print-renderer.mjs's `figureImageSrc` doc comment.
  // figure-render cut: `images` is an out-parameter buildPrintHtml
  // populates ONLY in imageMode:'file' — exportPrintHtml returns it so such
  // a caller can copy the real PNGs next to the HTML. Destructuring callers
  // (sendHtml picks only `{ body, fileName }`) safely ignore the extra field.
  function exportPrintHtml(input, { imageMode = 'web' } = {}) {
    const title = requiredString(input.title, 'title')
    const versionType = requiredEnum(input.versionType, ['student', 'teacher'], 'versionType')
    const exportItems = resolveExportItems(input, getQuestionGroupDetail)
    const printStyle = input.printStyle === 'handout' ? 'handout' : 'exam'
    const questionNumberStart = normalizedQuestionNumberStart(input)
    const blocks = Array.isArray(input.blocks) ? input.blocks : null

    const images = []
    const normalizationDiagnostics = []
    const canonicalConsumption = resolveCanonicalConsumption
      ? resolveCanonicalConsumption({
          consumerId: 'print_pdf',
          items: exportItems,
        })
      : null
    const grammarFillChrome = loadCanonicalGrammarFillPrintChrome({
      exportItems,
      canonicalConsumption,
      paperAssetsDir: paperAssetsDir || rootDir,
      versionType,
    })
    const html = buildPrintHtml({
      title,
      versionType,
      printStyle,
      items: exportItems,
      blocks,
      questionNumberStart,
      paperAssetsDir,
      imageMode,
      images,
      normalizationDiagnostics,
      canonicalConsumption,
      grammarFillChrome,
    })
    const versionLabel = versionType === 'student' ? '学生版' : '教师版'
    const fileName = `${safeFileTitle(title)}-${versionLabel}-精排.html`

    return { body: html, fileName, images, normalizationDiagnostics }
  }

  function exportCompanionAnalysisHtml(input) {
    const paperId = requiredString(input.paperId, 'paperId')
    const source = loadCompanionAnalysisSource({ paperAssetsDir, paperId })
    return {
      body: buildCompanionAnalysisHtml(source),
      fileName: companionAnalysisFileName(source.paperAsset, 'html'),
    }
  }

  return {
    exportCompanionAnalysisHtml,
    exportPrintHtml,
    sendBinary,
    sendPdf,
  }
}

export { sendBinary, sendPdf }
