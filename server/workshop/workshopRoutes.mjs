import { randomUUID } from 'node:crypto'

import { validateCopybookRecipe } from '../../shared/copybook/copybookRecipe.mjs'
import { validateHandoutRecipe } from '../../shared/handout/handoutRecipe.mjs'
import { layoutCopybook } from '../../shared/copybook/copybookLayout.mjs'
import { renderCopybookDocumentHtml } from '../../shared/copybook/copybookHtml.mjs'
import { resolveDataUserId } from '../auth/auth.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import { embeddedPaperFontCss } from '../paper-fonts.mjs'
import { transientErrorResponse } from '../renderErrors.mjs'
import { defineRoute, readJsonRouteBody } from '../router/index.mjs'
import { runtimeState } from '../runtimeState.mjs'
import {
  createWorkshopDocument,
  deleteWorkshopDocument,
  getWorkshopDocument,
  listWorkshopDocuments,
  normalizeWorkshopTool,
  updateWorkshopDocument,
  WORKSHOP_RECIPE_MAX_BYTES,
} from '../user-data/workshopDocuments.mjs'
import {
  COPYBOOK_MAX_STUDENTS,
  copybookFontDataUrls,
  CopybookPdfError,
  planCopybookPdf,
  printCopybookHtml,
} from './copybookPdf.mjs'
import { handoutPdfFileName, printHandoutPdf } from './handoutPdf.mjs'
import { lectureCoverage, lectureExampleItemsFromFiles, lectureSourceFromFiles, loadLectureFiles } from './lectureSource.mjs'

// Teacher toolbox documents and 字帖 PDF (handwriting editor phase 1 B).
//   GET    /api/workshop/documents?tool=copybook
//   POST   /api/workshop/documents            { tool, title, recipe }
//   GET    /api/workshop/documents/:id
//   PUT    /api/workshop/documents/:id        { title?, recipe?, baseRevision }
//   DELETE /api/workshop/documents/:id
//   POST   /api/workshop/pdf                  { documentId | recipe, studentIds? }
//   GET    /api/workshop/lecture-source?paperId=   讲义讲评初稿的内容（一次一份卷，按这次请求的出版可见性读）
//   GET    /api/workshop/example-items?paperId=&groupId=   能做成例题卡的阅读、完形小题（同上读法，一次一份卷）
//   POST   /api/workshop/lecture-coverage {paperIds}     这些卷各有哪些题型的分析（只看文件在不在，选卷处标「无解析」用）

const VALIDATORS = Object.freeze({ copybook: validateCopybookRecipe, handout: validateHandoutRecipe, 'handout-template': validateHandoutRecipe })
const BODY_LIMIT = WORKSHOP_RECIPE_MAX_BYTES + 32 * 1024
// Longer than the worst render: 60 s queue wait + three 45 s steps.
const PDF_LEASE_MS = 240_000
const PDF_RATE = Object.freeze({ limit: 30, windowMs: 10 * 60 * 1000 })

function send(response, status, body, headers = {}) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, {
    'cache-control': 'private, no-store',
    'content-type': 'application/json; charset=utf-8',
    ...headers,
  })
  response.end(JSON.stringify(body))
}

function sendError(response, error, requestId) {
  if (error?.message === 'Request body too large') {
    send(response, 413, { error: '请求太大了。', code: 'workshop_request_too_large', requestId })
    return
  }
  if (error?.message === 'Invalid JSON body') {
    send(response, 400, { error: '请求格式不对。', code: 'workshop_request_invalid', requestId })
    return
  }
  if (error?.code === 'TRANSLATION_CSRF') {
    send(response, 403, { error: '请求来源不对，请刷新页面再试。', code: 'workshop_cross_origin', requestId })
    return
  }
  const status = Number(error?.status) || 0
  if (status === 415 || (error?.code && String(error.code).startsWith('TRANSLATION_'))) {
    send(response, status >= 400 && status < 500 ? status : 400, { error: '请求格式不对。', code: 'workshop_request_invalid', requestId })
    return
  }
  if (status >= 400 && status < 500) {
    const body = { error: error.message, code: error.code || 'workshop_request_invalid', requestId }
    if (error.details) body.details = error.details
    if (error.document) body.document = error.document
    if (error.totalPages) body.totalPages = error.totalPages
    send(response, status, body)
    return
  }
  const transient = transientErrorResponse?.(error)
  if (transient) {
    send(response, transient.status, { ...transient.body, requestId }, transient.headers || {})
    return
  }
  if (status === 503 || error?.code === 'PAPER_FONT_UNAVAILABLE') {
    send(response, 503, { error: status === 503 ? error.message : '字体暂时没加载好，请稍后重试。', code: error.code, requestId, retryable: true })
    return
  }
  console.error('[workshop]', requestId, error)
  send(response, 500, { error: '出了点问题，请稍后重试。', code: 'workshop_failed', requestId })
}

function userIdFrom(context) {
  return resolveDataUserId(context)
}

function publicOrigin(context) {
  return context.paperTranslation?.config?.publicOrigin || ''
}

async function readWriteBody(request, context) {
  assertSameOrigin(request, { publicOrigin: publicOrigin(context) })
  assertJsonContentType(request)
  const body = await readJsonRouteBody(request, { maxBytes: BODY_LIMIT })
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid JSON body')
  return body
}

function withUserDb(context, callback) {
  // Writable on purpose: the first open after a deploy creates the table.
  const db = context.openUserDatabase({ readOnly: false })
  try {
    return callback(db)
  } finally {
    db.close()
  }
}

function decodeId(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return ''
  }
}

function validatorFor(tool) {
  return VALIDATORS[normalizeWorkshopTool(tool)]
}

// Roster lookup for 每人一张: only the requesting teacher's own students count;
// ids that are not theirs (or no longer exist) are skipped and reported.
export function resolveCopybookStudents(db, userId, studentIds) {
  if (studentIds === undefined || studentIds === null) return { students: [], skipped: 0 }
  if (!Array.isArray(studentIds) || studentIds.some(id => typeof id !== 'string' || !id || id.length > 120)) {
    throw new CopybookPdfError('学生名单格式不对。', 400, 'copybook_students_invalid')
  }
  const unique = [...new Set(studentIds)]
  if (unique.length > COPYBOOK_MAX_STUDENTS) {
    throw new CopybookPdfError(`每人一张一次最多 ${COPYBOOK_MAX_STUDENTS} 人。`, 400, 'copybook_too_many_students')
  }
  if (!unique.length) return { students: [], skipped: 0 }
  const rows = db.prepare(`SELECT id, display_name FROM vocabulary_students
    WHERE user_id = ? AND id IN (${unique.map(() => '?').join(', ')})`).all(userId, ...unique)
  const byId = new Map(rows.map(row => [row.id, row.display_name]))
  const students = unique.filter(id => byId.has(id)).map(id => ({ id, displayName: byId.get(id) }))
  return { students, skipped: unique.length - students.length }
}

export function pdfFileName(title, copies) {
  const stem = String(title || '字帖').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const short = [...stem].slice(0, 60).join('') || '字帖'
  // A title that already says 字帖 gets no second 字帖.
  const kind = short.includes('字帖') ? '' : '-字帖'
  return copies > 1 ? `${short}${kind}-每人一张-${copies}人.pdf` : `${short}${kind}.pdf`
}

export async function buildCopybookPdf({ recipe, students, printHtml = printCopybookHtml, fontUrls = copybookFontDataUrls() }) {
  const layout = layoutCopybook(recipe)
  const plan = planCopybookPdf({ layout, students })
  const html = renderCopybookDocumentHtml(recipe, { students, fontUrls, paperFontCss: embeddedPaperFontCss() })
  const result = await printHtml(html, { expectedPages: plan.totalPages, expectedCopies: plan.copies })
  return { ...result, plan }
}

export async function buildHandoutPdf({ recipe, printPdf = printHandoutPdf }) {
  return printPdf(recipe)
}

export function createWorkshopRoutes({ buildPdf = buildCopybookPdf, buildHandout = buildHandoutPdf, paperAssetsDir = null } = {}) {
  return [
    defineRoute('GET', /^\/api\/workshop\/lecture-source$/, ({ request, response, context }) => {
      const requestId = randomUUID()
      try {
        userIdFrom(context)
        const url = new URL(request.url, 'http://localhost')
        const root = paperAssetsDir || context.paperAssetsDir
        const files = root ? loadLectureFiles({ paperAssetsDir: root, paperId: url.searchParams.get('paperId') }) : null
        if (!files) {
          send(response, 404, { error: '找不到这份卷的讲评内容。', code: 'lecture_source_not_found', requestId })
          return
        }
        send(response, 200, lectureSourceFromFiles(files))
      } catch (error) {
        if (error?.code === 'lecture_source_invalid') {
          send(response, 400, { error: error.message, code: error.code, requestId })
          return
        }
        sendError(response, error, requestId)
      }
    }),
    defineRoute('GET', /^\/api\/workshop\/example-items$/, ({ request, response, context }) => {
      const requestId = randomUUID()
      try {
        userIdFrom(context)
        const url = new URL(request.url, 'http://localhost')
        const root = paperAssetsDir || context.paperAssetsDir
        const files = root ? loadLectureFiles({ paperAssetsDir: root, paperId: url.searchParams.get('paperId') }) : null
        if (!files) {
          send(response, 404, { error: '找不到这份卷。', code: 'lecture_source_not_found', requestId })
          return
        }
        const groupId = url.searchParams.get('groupId')
        send(response, 200, lectureExampleItemsFromFiles(files, { groupId: groupId && /^[A-Za-z0-9._:-]{1,160}$/u.test(groupId) ? groupId : null }))
      } catch (error) {
        if (error?.code === 'lecture_source_invalid') {
          send(response, 400, { error: error.message, code: error.code, requestId })
          return
        }
        sendError(response, error, requestId)
      }
    }),
    defineRoute('POST', /^\/api\/workshop\/lecture-coverage$/, async ({ request, response, context }) => {
      const requestId = randomUUID()
      try {
        const body = await readWriteBody(request, context)
        userIdFrom(context)
        const root = paperAssetsDir || context.paperAssetsDir
        send(response, 200, root ? lectureCoverage({ paperAssetsDir: root, paperIds: body?.paperIds }) : { papers: {} })
      } catch (error) {
        sendError(response, error, requestId)
      }
    }),
    defineRoute('GET', /^\/api\/workshop\/documents$/, ({ request, response, context }) => {
      const requestId = randomUUID()
      try {
        const url = new URL(request.url, 'http://localhost')
        const tool = url.searchParams.get('tool') || null
        const documents = withUserDb(context, db => listWorkshopDocuments(db, userIdFrom(context), { tool }))
        send(response, 200, { documents })
      } catch (error) {
        sendError(response, error, requestId)
      }
    }),

    defineRoute('POST', /^\/api\/workshop\/documents$/, async ({ request, response, context }) => {
      const requestId = randomUUID()
      try {
        const body = await readWriteBody(request, context)
        const document = withUserDb(context, db => createWorkshopDocument(db, userIdFrom(context), body, {
          validateRecipe: validatorFor(body?.tool),
        }))
        send(response, 201, { document })
      } catch (error) {
        sendError(response, error, requestId)
      }
    }),

    defineRoute('GET', /^\/api\/workshop\/documents\/([^/]+)$/, ({ response, match, context }) => {
      const requestId = randomUUID()
      try {
        const document = withUserDb(context, db => getWorkshopDocument(db, userIdFrom(context), decodeId(match[1])))
        send(response, 200, { document })
      } catch (error) {
        sendError(response, error, requestId)
      }
    }),

    defineRoute('PUT', /^\/api\/workshop\/documents\/([^/]+)$/, async ({ request, response, match, context }) => {
      const requestId = randomUUID()
      try {
        const body = await readWriteBody(request, context)
        const userId = userIdFrom(context)
        const id = decodeId(match[1])
        const document = withUserDb(context, (db) => {
          const current = getWorkshopDocument(db, userId, id)
          return updateWorkshopDocument(db, userId, id, body, { validateRecipe: validatorFor(current.tool) })
        })
        send(response, 200, { document })
      } catch (error) {
        sendError(response, error, requestId)
      }
    }),

    defineRoute('DELETE', /^\/api\/workshop\/documents\/([^/]+)$/, ({ request, response, match, context }) => {
      const requestId = randomUUID()
      try {
        assertSameOrigin(request, { publicOrigin: publicOrigin(context) })
        withUserDb(context, db => deleteWorkshopDocument(db, userIdFrom(context), decodeId(match[1])))
        if (!response.writableEnded) {
          response.writeHead(204, { 'cache-control': 'private, no-store' })
          response.end()
        }
      } catch (error) {
        sendError(response, error, requestId)
      }
    }),

    defineRoute('POST', /^\/api\/workshop\/pdf$/, async ({ request, response, context }) => {
      const requestId = randomUUID()
      let release = null
      try {
        const body = await readWriteBody(request, context)
        const userId = userIdFrom(context)
        const hasDocument = typeof body?.documentId === 'string' && body.documentId.length > 0
        const hasRecipe = body?.recipe !== undefined
        if (hasDocument === hasRecipe) {
          throw new CopybookPdfError('请给出文档或内容其中之一。', 400, 'workshop_pdf_source_invalid')
        }
        const { recipe, title, students, skipped, handout } = withUserDb(context, (db) => {
          let source
          if (hasDocument) {
            const document = getWorkshopDocument(db, userId, body.documentId)
            source = { tool: document.tool, recipe: document.recipe, title: document.title }
          } else {
            source = { tool: body.recipe?.tool, recipe: body.recipe, title: body.recipe?.title }
          }
          if (source.tool === 'handout') {
            // 讲义（BUB-535 第 4 步）：配方校验后整份交给 handoutPdf 量、摆、打印。
            const checkedHandout = validateHandoutRecipe(source.recipe)
            if (!checkedHandout?.ok) {
              throw new CopybookPdfError('讲义内容无效。', 400, 'workshop_recipe_invalid', {
                details: Array.isArray(checkedHandout?.errors) ? checkedHandout.errors.slice(0, 20) : [],
              })
            }
            return { recipe: checkedHandout.recipe, title: source.title, students: [], skipped: 0, handout: true }
          }
          if (source.tool !== 'copybook') throw new CopybookPdfError('目前只能给字帖和讲义出 PDF。', 400, 'workshop_pdf_tool_unsupported')
          const checked = validateCopybookRecipe(source.recipe)
          if (!checked?.ok) {
            throw new CopybookPdfError('字帖内容无效。', 400, 'workshop_recipe_invalid', {
              details: Array.isArray(checked?.errors) ? checked.errors.slice(0, 20) : [],
            })
          }
          const studentIds = body.studentIds !== undefined ? body.studentIds : checked.recipe.roster?.studentIds
          return { recipe: checked.recipe, title: source.title, ...resolveCopybookStudents(db, userId, studentIds) }
        })

        // One PDF at a time per user, across API processes. Taken before the
        // rate count, so a double click's refused second request costs nothing.
        release = runtimeState().tryLease('copybook-pdf', userId, PDF_LEASE_MS)
        if (!release) throw new CopybookPdfError(handout ? '上一份 PDF 还在生成，请等它完成。' : '上一份字帖还在生成，请等它完成。', 429, 'copybook_pdf_busy')
        const admission = runtimeState().admit('copybook-pdf', userId, PDF_RATE)
        if (!admission.allowed) {
          throw new CopybookPdfError('生成得太频繁了，请稍后再试。', 429, 'copybook_pdf_rate_limited', {
            retryAfterMs: admission.retryAfterMs,
          })
        }

        if (handout) {
          const made = await buildHandout({ recipe })
          const fileName = handoutPdfFileName(title, recipe.page?.edition)
          if (response.destroyed || response.writableEnded) return
          response.writeHead(200, {
            'cache-control': 'private, no-store',
            'content-type': 'application/pdf',
            'content-disposition': `attachment; filename="handout.pdf"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
            'x-handout-page-count': String(made.pageCount),
            'x-file-name': encodeURIComponent(fileName),
          })
          response.end(Buffer.from(made.pdfBytes))
          return
        }
        const result = await buildPdf({ recipe, students })
        const fileName = pdfFileName(title, result.plan.copies)
        if (response.destroyed || response.writableEnded) return
        response.writeHead(200, {
          'cache-control': 'private, no-store',
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename="copybook.pdf"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
          'x-copybook-page-count': String(result.pageCount),
          'x-copybook-students': String(students.length),
          'x-copybook-skipped-students': String(skipped),
          'x-file-name': encodeURIComponent(fileName),
        })
        response.end(Buffer.from(result.pdfBytes))
      } catch (error) {
        sendError(response, error, requestId)
      } finally {
        release?.()
      }
    }),
  ]
}
