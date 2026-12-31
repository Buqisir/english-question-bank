import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { defineRoute } from '../router/index.mjs'
import { frozenProductLabel } from '../paper-import/pdfProductSet.mjs'
import { BLOCK_PDF_PRODUCTS, PAPER_PDF_PRODUCTS, requirePaperPdfEdition } from '../../shared/paperPdfProducts.mjs'
import { paperFontUnavailableResponse } from '../paper-fonts.mjs'
import { transientErrorResponse } from '../renderErrors.mjs'
import { recordCommunityUsageSafely } from '../community/usageStore.mjs'

function routeError(error) {
  return error instanceof Error ? error.message : String(error)
}

function sendExportError(response, context, error) {
  if (error?.code === 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE') {
    return context.sendJson(response, 503, { error: routeError(error), code: error.code })
  }
  const font = paperFontUnavailableResponse(error)
  if (font) return context.sendJson(response, font.status, font.body)
  const transient = transientErrorResponse(error, { lane: 'exports' })
  if (transient) return context.sendJson(response, transient.status, transient.body)
  context.sendJson(response, ['PUBLICATION_NOT_FOUND', 'PDF_UPGRADE_PACK_NOT_FOUND'].includes(error?.code) ? 404 : error?.code === 'RENDERER_MISSING' ? 503 : 400, { error: routeError(error) })
}

function sendHtml(response, { body, fileName }, headOnly = false) {
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'x-file-name': encodeURIComponent(fileName),
  })
  response.end(headOnly ? undefined : body)
}

// 社区「N 人用过」（ADR-0029）：下载整卷 PDF 算用过这份卷。发完文件再记，记不上不影响下载。
// 只记 PDF，不记 Print HTML（那是内部排版预览）。
function recordPaperPdfDownload(context, paperId) {
  if (typeof context.openUserDatabase !== 'function' || typeof context.resolveDataUserId !== 'function') return
  try {
    const userId = context.resolveDataUserId(context)
    const userDb = context.openUserDatabase()
    try {
      // 下载时别的写入占着库就等一会儿，不要直接丢掉这一笔。
      userDb.exec?.('PRAGMA busy_timeout = 2000')
      recordCommunityUsageSafely(userDb, { userId, entries: [{ paperId }], source: 'pdf' })
    } finally {
      userDb.close()
    }
  } catch (error) {
    console.warn(`[community] pdf usage not recorded: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function assemblyTargets(context, input) {
  const lookup = context.draftPaperStore?.groupCanonicalSourcePaperIds
  if (!lookup || !Array.isArray(input?.items)) return []
  const paperIds = new Set()
  for (const item of input.items.slice(0, 200)) {
    try {
      for (const paperId of lookup(String(item?.questionGroupId ?? ''))) paperIds.add(paperId)
    } catch {
      // A group that cannot be looked up is reported by the product itself.
    }
  }
  return [...paperIds].map(paperId => ({ paperId, consumerId: 'print_pdf' }))
}

export function createExportRoutes(exportImplementation) {
  const { sendPdf } = exportImplementation

  return [
    // Retain the address with an explicit retirement response, never silently
    // relabel teacher analyses or modelAnswer as a source-reference booklet.
    defineRoute('POST', /^\/api\/exports\/companion-analysis-(?:html|pdf)$/, ({ response, context }) => {
      context.sendJson(response, 410, { error: '配套解析导出已退役，请选择四款 PDF 产品；历史文件保持原样' })
    }),

    defineRoute('POST', /^\/api\/exports\/print-(html|pdf)$/, async ({ request, response, match, context }) => {
      try {
        const input = await context.readJsonBody(request)
        const edition = requirePaperPdfEdition(input.edition)
        // BUB-554: the body names the groups; their papers are validated in the worker first.
        await prepareBodyCanonicalTargets(context, assemblyTargets(context, input))
        const result = await context.draftPaperStore.getAssemblyPaperProduct(input)
        const name = `${result.draftPaper.title.replace(/[\\/:*?"<>|]/g, '-')}-${PAPER_PDF_PRODUCTS[edition]}`
        if (match[1] === 'html') sendHtml(response, { body: result.paginatedHtml, fileName: `${name}.html` })
        else sendPdf(response, result.pdfBytes, `${name}.pdf`, '')
      } catch (error) {
        sendExportError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/exports\/papers\/([^/]+)\/products$/, async ({ response, url, match, context }) => {
      response.setHeader('cache-control', 'private, no-store')
      try {
        const inventory = await context.draftPaperStore.getPublishedPaperProductInventory(
          decodeURIComponent(match[1]), url.searchParams.get('publicationDigest'))
        context.sendJson(response, 200, inventory)
      } catch (error) {
        context.sendJson(response, error?.code === 'PUBLICATION_NOT_FOUND' ? 404 : 409, { error: routeError(error) })
      }
    }),

    ...['GET', 'HEAD'].map(method => defineRoute(method, /^\/api\/exports\/papers\/([^/]+)\/(pdf|print)$/, async ({ request, response, url, match, context }) => {
      try {
        if (url.searchParams.has('versionType') || url.searchParams.has('pageLayout')) throw new Error('当前产品只使用 edition')
        const edition = url.searchParams.get('edition')
        // BUB-524: the upgrade-pack products are PDF only (no print HTML).
        const block = Object.hasOwn(BLOCK_PDF_PRODUCTS, edition)
        if (block && match[2] === 'print') throw new Error('这一款只有 PDF')
        const label = block ? BLOCK_PDF_PRODUCTS[edition] : frozenProductLabel(edition)
        const result = await context.draftPaperStore.getPublishedPaperProduct(decodeURIComponent(match[1]), edition,
          url.searchParams.get('publicationDigest'))
        const name = `${result.draftPaper.title.replace(/[\\/:*?"<>|]/g, '-')}-${label}`
        response.setHeader('cache-control', 'private, no-store')
        if (match[2] === 'print') sendHtml(response, { body: result.paginatedHtml, fileName: `${name}.html` }, request.method === 'HEAD')
        else {
          response.writeHead(200, { 'content-type': 'application/pdf',
            'content-length': result.pdfBytes.length,
            'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(`${name}.pdf`)}`,
            'x-file-name': encodeURIComponent(`${name}.pdf`) })
          response.end(request.method === 'HEAD' ? undefined : result.pdfBytes)
          if (request.method === 'GET') recordPaperPdfDownload(context, decodeURIComponent(match[1]))
        }
      } catch (error) {
        sendExportError(response, context, error)
      }
    })),
  ]
}
