import { defineRoute } from '../router/index.mjs'
import { transientErrorCode, transientErrorResponse } from '../renderErrors.mjs'
import archiver from 'archiver'
import { vocabularyAppOrigin } from '../config.mjs'
import {
  createVocabularyPrintJob,
  deleteVocabularyPrintJob,
  readVocabularyPrintJob,
} from './vocabularyPrintJobs.mjs'
import {
  getMarkSheet,
  getStudentMarkStates,
  listMarkHistory,
  readCarriedEntries,
  saveMarkSheet,
  saveMarkSheetPage,
} from './markSheetStore.mjs'
import { readVocabularyProgramResponse, sendVocabularyProgramResponse } from './programResponse.mjs'
import {
  VocabularyStoreError,
  buildCombinedVocabularyPrintPayload,
  buildVocabularyMeaningRecallRecordPrintPayload,
  buildVocabularyDictationTaskPrintPayload,
  createVocabularyDictationTask,
  createVocabularyMeaningRecallRecord,
  createVocabularyStudent,
  createVocabularyReviewRun,
  createVocabularySetFromEntries,
  decideVocabularyReviewEntry,
  discardVocabularyReviewRun,
  freezeVocabularySet,
  getPublicVocabularyDictationResource,
  getPublicVocabularyListenResource,
  getCurrentVocabularyReviewRun,
  getPublicVocabularyShare,
  getStudentVocabularyMeaningStates,
  getSuggestedVocabularyMeaningRecall,
  getVocabularyDictationRecord,
  getVocabularyDictationTask,
  getVocabularyMeaningRecallRecord,
  getVocabularyProgress,
  getVocabularyReviewRun,
  getVocabularySet,
  getVocabularySetForReviewRun,
  listVocabularyDictationRecords,
  listVocabularyDictationTasks,
  listVocabularyMeaningRecallRecords,
  listVocabularySetLibrary,
  listVocabularyStudents,
  listVocabularyPrograms,
  listVocabularySets,
  renameVocabularySet,
  restoreVocabularyMeaningRecallRecord,
  revokeVocabularyDictationTaskShare,
  revokeVocabularyShare,
  setVocabularyProgressStart,
  shareVocabularyDictationTask,
  shareVocabularySet,
  undoVocabularyReviewDecision,
  updateStudentVocabularyWordFlag,
  updateVocabularyMeaningRecallRecord,
  voidVocabularyMeaningRecallRecord,
} from './vocabularyStore.mjs'

// 一次最多 3000 个词条编号，连作答约 300 KB。
const WORD_LIST_BODY_MAX_BYTES = 600_000

const REVIEW_PRINT_MAX_ENTRIES = 1200
const VOCABULARY_MATERIAL_KINDS = ['cards', 'dictation', 'answer', 'handwriting']

function decodePathPart(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new VocabularyStoreError('路径参数无效。')
  }
}

function readQueryPart(request, name) {
  const value = new URL(request.url ?? '/', 'http://localhost').searchParams.get(name)
  if (!value) throw new VocabularyStoreError(`${name}不能为空。`)
  return value
}

/** 纸上的码要用老师手机能打开的网址：老师从哪个网址下载，就印哪个。 */
function siteOrigin(request) {
  const origin = String(request.headers.origin ?? '')
  return /^https?:\/\/[\w.:-]+$/u.test(origin) ? origin : vocabularyAppOrigin
}

function readQuery(request) {
  return new URL(request.url ?? '/', 'http://localhost').searchParams
}

function readOptionalQueryPart(request, name) {
  return new URL(request.url ?? '/', 'http://localhost').searchParams.get(name)?.trim() || null
}

// Exported for scripts/verify-print-pdf-error-classification.mjs only.
export function sendVocabularyError(response, context, error) {
  if (error instanceof VocabularyStoreError) {
    context.sendJson(response, error.status, { error: error.code, message: error.message })
    return
  }
  // BUB-323 B2: 词汇 PDF 排版超时或 Chromium 断开时回 503 + 中文 + 可重试，不再落到全局 500 英文原文。
  // 只接排版这两类：数据库正忙照旧走全局 409；响应头已发出时交给全局处理器（只记一次）。
  if (!response.headersSent && ['RENDER_TIMEOUT', 'RENDERER_DISCONNECTED', 'RENDERER_BUSY', 'RENDERER_CANCELLED'].includes(transientErrorCode(error))) {
    const transient = transientErrorResponse(error, { lane: 'vocabulary' })
    context.sendJson(response, transient.status, { ...transient.body, message: transient.body.error })
    return
  }
  throw error
}

function withUserDb(context, readOnly, callback) {
  const db = context.openUserDatabase({ readOnly })
  try {
    return callback(db)
  } finally {
    db.close()
  }
}

function withBankDb(context, readOnly, callback) {
  const db = context.openDatabase({ readOnly })
  try {
    return callback(db)
  } finally {
    db.close()
  }
}

function withVocabularyDbs(context, callback) {
  const userDb = context.openUserDatabase({ readOnly: false })
  const bankDb = context.openDatabase({ readOnly: true })
  try {
    return callback({ userDb, bankDb })
  } finally {
    bankDb.close()
    userDb.close()
  }
}

function sendVocabularyPdf(response, body, fileName) {
  response.writeHead(200, {
    'content-disposition': `attachment; filename="vocabulary-sheet.pdf"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'content-type': 'application/pdf',
    'x-file-name': encodeURIComponent(fileName),
  })
  response.end(body)
}

function sendVocabularyZipHeaders(response, fileName) {
  response.writeHead(200, {
    'content-disposition': `attachment; filename="vocabulary-review-materials.zip"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'content-type': 'application/zip',
    'x-file-name': encodeURIComponent(fileName),
  })
}

function isVocabularyMaterialKind(kind) {
  return VOCABULARY_MATERIAL_KINDS.includes(kind)
}

function isVocabularyPictureKind(kind) {
  return kind === 'picture-practice' || kind === 'picture-answer'
}

/** 例句填空和答案：一组里每个词都出题，学生纸和答案页数一样。 */
function isVocabularyClozeKind(kind) {
  return kind === 'cloze' || kind === 'cloze-answer'
}

function readVocabularyMaterialKinds(input) {
  const kinds = Array.isArray(input.kinds)
    ? [...new Set(input.kinds.map((value) => String(value ?? '').trim()).filter(Boolean))]
    : []
  if (kinds.includes('word-search')) {
    throw new VocabularyStoreError('圈词与拼写已停用。', 410, 'vocabulary_word_search_retired')
  }
  if (!kinds.length || kinds.some((kind) => !isVocabularyMaterialKind(kind))) {
    throw new VocabularyStoreError('资料包类型无效。', 400, 'invalid_vocabulary_bundle_kinds')
  }
  return kinds
}

function selectVocabularyPrintEntries(payload, rawEntryIds) {
  if (!Array.isArray(rawEntryIds)) return payload
  const selectedEntryIds = [...new Set(rawEntryIds.map((value) => String(value ?? '').trim()).filter(Boolean))]
  if (!selectedEntryIds.length || selectedEntryIds.length > 3000) {
    throw new VocabularyStoreError('字帖必须选择1–3000个单词。', 400, 'invalid_vocabulary_handwriting_selection')
  }
  const requested = new Set(selectedEntryIds)
  const sourceEntries = payload.vocabularySet.entries
  const seen = new Set()
  const selectedEntries = sourceEntries.filter((entry) => {
    if (!requested.has(entry.id) || seen.has(entry.id)) return false
    seen.add(entry.id)
    return true
  })
  if (selectedEntries.length !== requested.size) {
    throw new VocabularyStoreError('字帖所选单词不属于当前资料。', 400, 'invalid_vocabulary_handwriting_entries')
  }
  const sourceSections = payload.sections?.length
    ? payload.sections
    : [{ startIndex: 0, title: payload.vocabularySet.title }]
  const sections = []
  let activeTitle = null
  const sectioned = new Set()
  sourceEntries.forEach((entry, sourceIndex) => {
    if (!requested.has(entry.id) || sectioned.has(entry.id)) return
    sectioned.add(entry.id)
    const sourceSection = [...sourceSections].reverse().find((section) => section.startIndex <= sourceIndex)
    const title = sourceSection?.title || payload.vocabularySet.title
    if (title !== activeTitle) {
      activeTitle = title
      sections.push({ startIndex: selectedEntries.findIndex((selected) => selected.id === entry.id), title })
    }
  })
  return {
    ...payload,
    vocabularySet: {
      ...payload.vocabularySet,
      entryCount: selectedEntries.length,
      entries: selectedEntries,
    },
    sections,
  }
}

function buildVocabularySetPrintPayload(vocabularySet, accent) {
  return {
    vocabularySet,
    sections: [{ startIndex: 0, title: vocabularySet.title }],
    accent,
    materialLayout: 'dedupe',
  }
}

const WEEK_PLAN_KINDS = [...VOCABULARY_MATERIAL_KINDS, 'picture-practice', 'picture-answer', 'cloze', 'cloze-answer']

/**
 * 一组词分到几天（BUB-793）：哪天哪些词由页面排好传来，这里核对都是这组里的词，每种资料出一份 PDF，按天另起一页。
 * 字帖只印新背的四天，看图说义这一周的词各印一次；都不印听写二维码，扫码听写的次序和每天的次序对不上。
 */
export function buildVocabularyWeekPrintPayloads(vocabularySet, input, carriedEntries = [], saveSheet = null) {
  const kinds = Array.isArray(input.kinds) ? WEEK_PLAN_KINDS.filter((kind) => input.kinds.includes(kind)) : []
  if (!kinds.length || kinds.length !== new Set(input.kinds).size) {
    throw new VocabularyStoreError('请至少选一种资料。', 400, 'invalid_vocabulary_bundle_kinds')
  }
  const days = Array.isArray(input.days) ? input.days : []
  if (!days.length || days.length > 30) throw new VocabularyStoreError('分好的词单无效。', 400, 'invalid_vocabulary_week_plan')
  const entryById = new Map([...vocabularySet.entries, ...carriedEntries].map((entry) => [entry.id, entry]))
  const plan = days.map((day) => {
    const title = String(day?.title ?? '').trim().slice(0, 40)
    const entries = Array.isArray(day?.entryIds) ? day.entryIds.map((id) => entryById.get(id)) : []
    if (!title || !entries.length || entries.some((entry) => !entry)) {
      throw new VocabularyStoreError('一周的词单里有不属于这组的词，请刷新页面。', 400, 'invalid_vocabulary_week_plan')
    }
    return { title, entries, review: day.review === true }
  })
  if (plan.reduce((total, day) => total + day.entries.length, 0) > REVIEW_PRINT_MAX_ENTRIES) {
    throw new VocabularyStoreError('一周的词太多，请把每天新背的个数调小。', 400, 'vocabulary_week_plan_too_large')
  }
  const newDays = plan.filter((day) => !day.review)
  const weekEntries = [...new Map(plan.flatMap((day) => day.entries).map((entry) => [entry.id, entry])).values()]
  const weekTitle = String(input.weekTitle ?? '').trim().slice(0, 20)
  const title = [vocabularySet.title, weekTitle].filter(Boolean).join(' ')
  return kinds.map((kind) => {
    const printed = kind === 'handwriting' && newDays.length ? newDays
      : isVocabularyPictureKind(kind) ? [{ title, entries: weekEntries }] : plan
    const sections = []
    const entries = []
    for (const day of printed) {
      sections.push({
        startIndex: entries.length,
        title: day.title,
        // 听写纸要能拍照记错词，每天一张，先记下这张纸上是哪些词。
        ...(kind === 'dictation' && saveSheet
          ? saveSheet({ title: [weekTitle, day.title].filter(Boolean).join(' '), entries: day.entries })
          : {}),
      })
      entries.push(...day.entries)
    }
    return {
      vocabularySet: {
        ...vocabularySet,
        title,
        entryCount: weekEntries.length,
        entries,
        share: kind === 'cards' ? vocabularySet.share : null,
      },
      sections,
      kinds: [kind],
      accent: input.accent,
      materialLayout: 'grouped',
      restartNumbers: true,
    }
  })
}

function readVocabularyHandwritingMode(rawMode) {
  if (rawMode === undefined || rawMode === null || rawMode === '') return 'standard'
  if (rawMode === 'standard' || rawMode === 'single') return rawMode
  throw new VocabularyStoreError('练字方式无效。', 400, 'invalid_vocabulary_handwriting_mode')
}

async function readOptionalVocabularyPrintOptions(request, context) {
  if (!String(request.headers['content-type'] ?? '').includes('application/json')) {
    return { selectedEntryIds: null, handwritingMode: 'standard' }
  }
  const input = await context.readJsonBody(request, { maxBytes: 100_000 })
  return {
    selectedEntryIds: input.selectedEntryIds,
    handwritingMode: readVocabularyHandwritingMode(input.handwritingMode),
  }
}

function vocabularyPdfFileName(title, entryCount, accent, kind = 'cards', handwritingMode = 'standard') {
  const safeTitle = String(title ?? '')
    .replace(/[\\/:*?"<>|]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 60) || '生词记忆纸'
  const countSuffix = new RegExp(`${entryCount}\\s*词$`, 'u').test(safeTitle) ? '' : `-${entryCount}词`
  const exportTitle = safeTitle
    .replace(new RegExp(`[·\\s-]*${entryCount}\\s*词$`, 'u'), '')
    .trim() || '生词组'
  if (kind === 'picture-practice') return '看图说义练习纸.pdf'
  if (kind === 'picture-answer') return `${exportTitle}-看图说义教师答案.pdf`
  if (isVocabularyClozeKind(kind)) return `${exportTitle}-例句填空${kind === 'cloze' ? '' : '答案'}-${entryCount}词.pdf`
  if (kind === 'answer') return `${exportTitle}-教师答案-${entryCount}词.pdf`
  if (kind === 'dictation') {
    return `${exportTitle}-听写纸-${entryCount}词-${accent === 'american' ? '美式' : '英式'}.pdf`
  }
  if (kind === 'handwriting') {
    return `${exportTitle}-衡水体字帖${handwritingMode === 'single' ? '-每词1遍' : ''}-${entryCount}词.pdf`
  }
  return `${safeTitle}${countSuffix}-${accent === 'american' ? '美式' : '英式'}.pdf`
}

function expectedVocabularyPrintPages(entryCount, kind, handwritingMode = 'standard') {
  if (kind === 'picture-practice') return undefined // Student sheets paginate after checking the actual images.
  if (kind === 'cards') return Math.ceil(entryCount / 6)
  if (isVocabularyClozeKind(kind)) return Math.ceil(entryCount / 12)
  if (kind === 'handwriting') return Math.ceil(entryCount / (handwritingMode === 'single' ? 10 : 7))
  return Math.ceil(entryCount / 15)
}

async function streamVocabularyMaterialBundle({
  request,
  response,
  context,
  userId,
  payloads,
  kinds,
  zipFileName,
}) {
  sendVocabularyZipHeaders(response, zipFileName)
  const archive = archiver('zip', { zlib: { level: 9 } })
  let activePrintJobId = null
  let archiveError = null
  let clientDisconnected = false
  archive.once('error', (error) => { archiveError = error })
  response.once('close', () => {
    if (response.writableEnded) return
    clientDisconnected = true
    archive.abort()
  })
  archive.on('warning', (warning) => {
    if (warning.code !== 'ENOENT') archive.emit('error', warning)
  })
  archive.pipe(response)
  try {
    renderMaterials:
    for (const payload of payloads) {
      for (const kind of payload.kinds ?? kinds) {
        if (clientDisconnected) break renderMaterials
        if (archiveError) throw archiveError
        activePrintJobId = createVocabularyPrintJob(userId, {
          ...payload,
          kind,
          shareKind: payload.vocabularySet.share?.status === 'active'
            ? kind === 'cards' ? 'listen' : kind === 'dictation' ? 'dictation' : null
            : null,
        })
        try {
          const hasQr = payload.vocabularySet.share?.status === 'active' && ['cards', 'dictation'].includes(kind)
          const result = await context.renderVocabularySetPdf({
            cookie: request.headers.cookie ?? '',
            printJobId: activePrintJobId,
            accent: payload.accent,
            kind,
            expectedPageCount: payload.materialLayout === 'grouped'
              ? undefined
              : expectedVocabularyPrintPages(payload.vocabularySet.entryCount, kind),
            expectedQrCount: hasQr ? 1 : 0,
          })
          if (clientDisconnected) break renderMaterials
          if (archiveError) throw archiveError
          archive.append(Buffer.from(result.pdfBytes), {
            name: vocabularyPdfFileName(
              payload.vocabularySet.title,
              payload.vocabularySet.entryCount,
              payload.accent,
              kind,
            ),
          })
        } finally {
          deleteVocabularyPrintJob(activePrintJobId)
          activePrintJobId = null
        }
      }
    }
    if (clientDisconnected) return
    if (archiveError) throw archiveError
    await archive.finalize()
  } catch (error) {
    if (activePrintJobId) deleteVocabularyPrintJob(activePrintJobId)
    throw error
  }
}

export function createVocabularyRoutes() {
  return [
    defineRoute('GET', /^\/api\/vocabulary\/programs$/, ({ request, response, context }) => {
      const programs = withBankDb(context, true, (db) => listVocabularyPrograms(db))
      const studentId = readOptionalQueryPart(request, 'studentId')
      if (!studentId) {
        context.sendJson(response, 200, { programs })
        return
      }
      const userId = context.resolveDataUserId(context)
      try {
        const programsWithProgress = withUserDb(context, true, (db) => programs.map((program) => ({
          ...program,
          progress: getVocabularyProgress(db, userId, studentId, program.id),
        })))
        context.sendJson(response, 200, { programs: programsWithProgress })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/programs\/([^/]+)$/, async ({ request, response, match, context }) => {
      const bytes = await readVocabularyProgramResponse(context.openDatabase, decodePathPart(match[1]))
      if (!bytes) {
        context.sendJson(response, 404, { error: 'program_not_found' })
        return
      }
      await sendVocabularyProgramResponse({ request, response }, bytes)
    }),

    defineRoute('GET', /^\/api\/vocabulary\/students$/, ({ response, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const students = withUserDb(context, false, (db) => listVocabularyStudents(db, userId))
        context.sendJson(response, 200, { students })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/students$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 10_000 })
      try {
        const student = withUserDb(context, false, (db) => createVocabularyStudent(db, userId, input))
        context.sendJson(response, 201, { student })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/progress\/([^/]+)$/, ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const programId = decodePathPart(match[1])
      try {
        const studentId = readQueryPart(request, 'studentId')
        const progress = withUserDb(context, true, (db) => getVocabularyProgress(db, userId, studentId, programId))
        context.sendJson(response, 200, { progress })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('PATCH', /^\/api\/vocabulary\/progress\/([^/]+)$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const programId = decodePathPart(match[1])
      const input = await context.readJsonBody(request, { maxBytes: 10_000 })
      try {
        const result = withVocabularyDbs(context, (dbs) => setVocabularyProgressStart(dbs, userId, {
          ...input,
          programId,
        }))
        context.sendJson(response, 200, result)
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/review-runs$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      try {
        const reviewRun = withVocabularyDbs(context, (dbs) => createVocabularyReviewRun(dbs, userId, input))
        context.sendJson(response, 201, { reviewRun })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/review-runs\/current$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const studentId = readQueryPart(request, 'studentId')
        const programId = readQueryPart(request, 'programId')
        const reviewRun = withUserDb(context, true, (db) =>
          getCurrentVocabularyReviewRun(db, userId, studentId, programId))
        context.sendJson(response, 200, { reviewRun })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/review-runs\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const result = withUserDb(context, true, (db) => {
          const reviewRun = getVocabularyReviewRun(db, userId, decodePathPart(match[1]))
          const vocabularySet = reviewRun.status === 'frozen'
            ? getVocabularySetForReviewRun(db, userId, reviewRun.id)
            : null
          return { reviewRun, vocabularySet }
        })
        context.sendJson(response, 200, result)
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('DELETE', /^\/api\/vocabulary\/review-runs\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const result = withUserDb(context, false, (db) =>
          discardVocabularyReviewRun(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, result)
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('PATCH', /^\/api\/vocabulary\/review-runs\/([^/]+)\/decision$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 10_000 })
      try {
        const reviewRun = withVocabularyDbs(context, (dbs) =>
          decideVocabularyReviewEntry(dbs, userId, decodePathPart(match[1]), input))
        context.sendJson(response, 200, { reviewRun })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/review-runs\/([^/]+)\/undo$/, ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const reviewRun = withVocabularyDbs(context, (dbs) =>
          undoVocabularyReviewDecision(dbs, userId, decodePathPart(match[1]), readQuery(request).get('expectedEntryId')))
        context.sendJson(response, 200, { reviewRun })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/review-runs\/([^/]+)\/freeze$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      try {
        const vocabularySet = withVocabularyDbs(context, (dbs) =>
          freezeVocabularySet(dbs, userId, decodePathPart(match[1]), input))
        context.sendJson(response, 201, { vocabularySet })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/set-library$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const query = readQuery(request)
      try {
        const library = withUserDb(context, false, (db) => listVocabularySetLibrary(db, userId, {
          studentId: query.get('studentId'),
          programId: query.get('programId') ?? 'wanwei-round-one-v1',
          page: query.get('page'),
          pageSize: query.get('pageSize'),
          query: query.get('query'),
          from: query.get('from'),
          to: query.get('to'),
        }))
        context.sendJson(response, 200, { library })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/print-jobs\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const printJob = readVocabularyPrintJob(userId, decodePathPart(match[1]))
      if (!printJob) {
        context.sendJson(response, 404, { error: 'vocabulary_print_job_not_found', message: '打印请求已过期，请重新生成。' })
        return
      }
      context.sendJson(response, 200, { printJob })
    }),


    defineRoute('POST', /^\/api\/vocabulary\/combined-pdf$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: WORD_LIST_BODY_MAX_BYTES })
      const accent = input.accent
      const kind = input.kind
      const handwritingMode = readVocabularyHandwritingMode(input.handwritingMode)
      if (accent !== 'american' && accent !== 'british') {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_accent', message: '合并打印必须选择英式或美式。' })
        return
      }
      if (kind === 'word-search') {
        context.sendJson(response, 410, { error: 'vocabulary_word_search_retired', message: '圈词与拼写已停用。' })
        return
      }
      if (!isVocabularyMaterialKind(kind)) {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_pdf_kind', message: '下载类型无效。' })
        return
      }
      let printJobId = null
      try {
        const payload = selectVocabularyPrintEntries(
          withUserDb(context, false, (db) => buildCombinedVocabularyPrintPayload(db, userId, input)),
          input.selectedEntryIds,
        )
        printJobId = createVocabularyPrintJob(userId, { ...payload, accent, kind, handwritingMode })
        const result = await context.renderVocabularySetPdf({
          cookie: request.headers.cookie ?? '',
          printJobId,
          accent,
          kind,
          expectedPageCount: input.mode === 'grouped'
            ? undefined
            : expectedVocabularyPrintPages(payload.vocabularySet.entryCount, kind, handwritingMode),
          expectedQrCount: 0,
        })
        sendVocabularyPdf(
          response,
          result.pdfBytes,
          vocabularyPdfFileName(payload.vocabularySet.title, payload.vocabularySet.entryCount, accent, kind, handwritingMode),
        )
      } catch (error) {
        sendVocabularyError(response, context, error)
      } finally {
        if (printJobId) deleteVocabularyPrintJob(printJobId)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/combined-materials\.zip$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: WORD_LIST_BODY_MAX_BYTES })
      if (input.accent !== 'american' && input.accent !== 'british') {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_accent', message: '资料包必须选择英式或美式。' })
        return
      }
      try {
        const kinds = readVocabularyMaterialKinds(input)
        const payload = withUserDb(context, false, (db) => buildCombinedVocabularyPrintPayload(db, userId, input))
        const zipFileName = `${String(payload.vocabularySet.title || '生词合集').replace(/[\\/:*?"<>|]/gu, ' ')}-全套资料.zip`
        await streamVocabularyMaterialBundle({
          request,
          response,
          context,
          userId,
          payloads: [{ ...payload, accent: input.accent }],
          kinds,
          zipFileName,
        })
      } catch (error) {
        if (response.headersSent) response.destroy(error instanceof Error ? error : new Error('生词资料包生成失败。'))
        else sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/dictation-tasks$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const query = readQuery(request)
      try {
        const tasks = withUserDb(context, false, (db) => listVocabularyDictationTasks(
          db,
          userId,
          readQueryPart(request, 'studentId'),
          { programId: query.get('programId'), limit: query.get('limit') },
        ))
        context.sendJson(response, 200, { tasks })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/dictation-tasks$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 80_000 })
      try {
        const task = withVocabularyDbs(context, (dbs) => createVocabularyDictationTask(dbs, userId, input))
        context.sendJson(response, 201, { task })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/meaning-recall-records$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const query = readQuery(request)
      try {
        const records = withUserDb(context, false, (db) => listVocabularyMeaningRecallRecords(
          db,
          userId,
          readQueryPart(request, 'studentId'),
          { programId: query.get('programId'), limit: query.get('limit') },
        ))
        context.sendJson(response, 200, { records })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/meaning-recall-records$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: WORD_LIST_BODY_MAX_BYTES })
      try {
        const record = withUserDb(context, false, (userDb) => createVocabularyMeaningRecallRecord(
          { userDb },
          userId,
          input,
        ))
        context.sendJson(response, 201, { record })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/meaning-recall-records\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const record = withUserDb(context, false, (db) => getVocabularyMeaningRecallRecord(
          db,
          userId,
          decodePathPart(match[1]),
        ))
        context.sendJson(response, 200, { record })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/meaning-recall-records\/([^/]+)\/material\.pdf$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const kind = readQuery(request).get('kind') ?? 'cards'
      if (kind === 'word-search') {
        context.sendJson(response, 410, { error: 'vocabulary_word_search_retired', message: '圈词与拼写已停用。' })
        return
      }
      if (!isVocabularyMaterialKind(kind)) {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_pdf_kind', message: '下载类型无效。' })
        return
      }
      const input = String(request.headers['content-type'] ?? '').includes('application/json')
        ? await context.readJsonBody(request, { maxBytes: 20_000 })
        : {}
      const accent = input.accent
      if (accent !== 'american' && accent !== 'british') {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_accent', message: '资料必须选择英式或美式。' })
        return
      }
      let printJobId = null
      try {
        const handwritingMode = readVocabularyHandwritingMode(input.handwritingMode)
        const payload = withUserDb(context, false, (db) => buildVocabularyMeaningRecallRecordPrintPayload(
          db,
          userId,
          decodePathPart(match[1]),
          { accent },
        ))
        printJobId = createVocabularyPrintJob(userId, {
          ...payload,
          accent,
          kind,
          handwritingMode,
          shareKind: payload.vocabularySet.share?.status === 'active'
            ? kind === 'cards' ? 'listen' : kind === 'dictation' ? 'dictation' : null
            : null,
        })
        const hasQr = payload.vocabularySet.share?.status === 'active' && ['cards', 'dictation'].includes(kind)
        const result = await context.renderVocabularySetPdf({
          cookie: request.headers.cookie ?? '',
          printJobId,
          accent,
          kind,
          expectedPageCount: expectedVocabularyPrintPages(payload.vocabularySet.entryCount, kind, handwritingMode),
          expectedQrCount: hasQr ? 1 : 0,
        })
        sendVocabularyPdf(
          response,
          result.pdfBytes,
          vocabularyPdfFileName(payload.vocabularySet.title, payload.vocabularySet.entryCount, accent, kind, handwritingMode),
        )
      } catch (error) {
        sendVocabularyError(response, context, error)
      } finally {
        if (printJobId) deleteVocabularyPrintJob(printJobId)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/meaning-recall-records\/([^/]+)\/materials\.zip$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 20_000 })
      if (input.accent !== 'american' && input.accent !== 'british') {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_accent', message: '资料包必须选择英式或美式。' })
        return
      }
      try {
        const payload = withUserDb(context, false, (db) => buildVocabularyMeaningRecallRecordPrintPayload(
          db,
          userId,
          decodePathPart(match[1]),
          { accent: input.accent },
        ))
        await streamVocabularyMaterialBundle({
          request,
          response,
          context,
          userId,
          payloads: [{ ...payload, accent: input.accent }],
          kinds: VOCABULARY_MATERIAL_KINDS,
          zipFileName: `${payload.vocabularySet.title}-${payload.vocabularySet.entryCount}词-全套资料.zip`,
        })
      } catch (error) {
        if (response.headersSent) response.destroy(error instanceof Error ? error : new Error('本轮错词资料包生成失败。'))
        else sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('PATCH', /^\/api\/vocabulary\/meaning-recall-records\/([^/]+)$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: WORD_LIST_BODY_MAX_BYTES })
      try {
        const record = withUserDb(context, false, (db) => updateVocabularyMeaningRecallRecord(
          db,
          userId,
          decodePathPart(match[1]),
          input,
        ))
        context.sendJson(response, 200, { record })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/meaning-recall-records\/([^/]+)\/void$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const record = withUserDb(context, false, (db) => voidVocabularyMeaningRecallRecord(
          db,
          userId,
          decodePathPart(match[1]),
        ))
        context.sendJson(response, 200, { record })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/meaning-recall-records\/([^/]+)\/restore$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const record = withUserDb(context, false, (db) => restoreVocabularyMeaningRecallRecord(
          db,
          userId,
          decodePathPart(match[1]),
        ))
        context.sendJson(response, 200, { record })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/meaning-review-states$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const query = readQuery(request)
      try {
        const states = withUserDb(context, false, (db) => getStudentVocabularyMeaningStates(
          db,
          userId,
          readQueryPart(request, 'studentId'),
          query.get('programId') ?? 'wanwei-round-one-v1',
        ))
        context.sendJson(response, 200, { states })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/meaning-review-suggestion$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const query = readQuery(request)
      try {
        const studentId = readQueryPart(request, 'studentId')
        const programId = query.get('programId') ?? 'wanwei-round-one-v1'
        const offset = Math.trunc(Number(query.get('utcOffset')))
        const utcOffset = Math.abs(offset) <= 14 * 60 ? offset : 0
        const entries = withUserDb(context, false, (db) => getSuggestedVocabularyMeaningRecall(
          db,
          userId,
          studentId,
          programId,
          query.get('target'),
          query.get('today') ?? undefined,
          listMarkHistory(db, userId, studentId, programId, utcOffset),
        ))
        context.sendJson(response, 200, { entries })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/dictation-tasks\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const task = withUserDb(context, false, (db) => getVocabularyDictationTask(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { task })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/dictation-tasks\/([^/]+)\/pdf$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const kind = readQuery(request).get('kind') ?? 'dictation'
      if (kind === 'word-search') {
        context.sendJson(response, 410, { error: 'vocabulary_word_search_retired', message: '圈词与拼写已停用。' })
        return
      }
      if (!isVocabularyMaterialKind(kind)) {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_pdf_kind', message: '下载类型无效。' })
        return
      }
      let printJobId = null
      try {
        const { selectedEntryIds, handwritingMode } = await readOptionalVocabularyPrintOptions(request, context)
        const payload = selectVocabularyPrintEntries(
          withUserDb(context, false, (db) => buildVocabularyDictationTaskPrintPayload(
            db,
            userId,
            decodePathPart(match[1]),
          )),
          selectedEntryIds,
        )
        printJobId = createVocabularyPrintJob(userId, {
          ...payload,
          kind,
          handwritingMode,
          shareKind: kind === 'cards' ? 'listen' : kind === 'dictation' ? 'dictation' : null,
        })
        const hasQr = payload.vocabularySet.share?.status === 'active' && ['cards', 'dictation'].includes(kind)
        const result = await context.renderVocabularySetPdf({
          cookie: request.headers.cookie ?? '',
          printJobId,
          accent: payload.accent,
          kind,
          expectedPageCount: payload.materialLayout === 'grouped'
            ? undefined
            : expectedVocabularyPrintPages(payload.vocabularySet.entryCount, kind, handwritingMode),
          expectedQrCount: hasQr ? 1 : 0,
        })
        sendVocabularyPdf(
          response,
          result.pdfBytes,
          vocabularyPdfFileName(payload.vocabularySet.title, payload.vocabularySet.entryCount, payload.accent, kind, handwritingMode),
        )
      } catch (error) {
        sendVocabularyError(response, context, error)
      } finally {
        if (printJobId) deleteVocabularyPrintJob(printJobId)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/dictation-task-materials\.zip$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 40_000 })
      const taskIds = Array.isArray(input.taskIds)
        ? [...new Set(input.taskIds.map((value) => String(value ?? '').trim()).filter(Boolean))]
        : []
      if (!taskIds.length || taskIds.length > 30) {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_bundle_tasks', message: '资料包必须包含1–30份听写任务。' })
        return
      }
      try {
        const kinds = readVocabularyMaterialKinds(input)
        const payloads = withUserDb(context, false, (db) => taskIds.map((taskId) => (
          buildVocabularyDictationTaskPrintPayload(db, userId, taskId)
        )))
        const studentIds = new Set(payloads.map((payload) => payload.vocabularySet.studentId))
        if (studentIds.size !== 1) {
          throw new VocabularyStoreError('资料包中的听写任务必须属于同一名学生。', 409, 'vocabulary_bundle_student_mismatch')
        }
        const firstTitle = payloads[0].vocabularySet.title.replace(/（\d+\/\d+）$/u, '').trim()
        const zipFileName = `${firstTitle || '错词复听写'}-资料.zip`
        await streamVocabularyMaterialBundle({ request, response, context, userId, payloads, kinds, zipFileName })
      } catch (error) {
        if (response.headersSent) {
          response.destroy(error instanceof Error ? error : new Error('错词资料包生成失败。'))
        } else {
          sendVocabularyError(response, context, error)
        }
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/dictation-tasks\/([^/]+)\/share$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const share = withUserDb(context, false, (db) => shareVocabularyDictationTask(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { share })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('DELETE', /^\/api\/vocabulary\/dictation-tasks\/([^/]+)\/share$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const share = withUserDb(context, false, (db) => revokeVocabularyDictationTaskShare(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { share })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/dictation-tasks\/([^/]+)\/records$/, ({ response, context }) => {
      context.resolveDataUserId(context)
      context.sendJson(response, 410, {
        error: 'vocabulary_dictation_grading_retired',
        message: '听写批改已停用；历史记录仍可查看。',
      })
    }),

    defineRoute('GET', /^\/api\/vocabulary\/dictation-records$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const query = readQuery(request)
      try {
        const records = withUserDb(context, false, (db) => listVocabularyDictationRecords(
          db,
          userId,
          readQueryPart(request, 'studentId'),
          { programId: query.get('programId'), limit: query.get('limit') },
        ))
        context.sendJson(response, 200, { records })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/dictation-records\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const record = withUserDb(context, false, (db) => getVocabularyDictationRecord(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { record })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('PATCH', /^\/api\/vocabulary\/dictation-records\/([^/]+)$/, ({ response, context }) => {
      context.resolveDataUserId(context)
      context.sendJson(response, 410, {
        error: 'vocabulary_dictation_grading_retired',
        message: '听写批改已停用；历史记录仍可查看。',
      })
    }),

    defineRoute('POST', /^\/api\/vocabulary\/dictation-records\/([^/]+)\/void$/, ({ response, context }) => {
      context.resolveDataUserId(context)
      context.sendJson(response, 410, {
        error: 'vocabulary_dictation_grading_retired',
        message: '听写批改已停用；历史记录仍可查看。',
      })
    }),

    defineRoute('POST', /^\/api\/vocabulary\/dictation-records\/([^/]+)\/restore$/, ({ response, context }) => {
      context.resolveDataUserId(context)
      context.sendJson(response, 410, {
        error: 'vocabulary_dictation_grading_retired',
        message: '听写批改已停用；历史记录仍可查看。',
      })
    }),

    defineRoute('PATCH', /^\/api\/vocabulary\/review-states\/([^/]+)\/flag$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 10_000 })
      try {
        const flag = withUserDb(context, false, (db) => updateStudentVocabularyWordFlag(
          db,
          userId,
          input.studentId,
          input.programId ?? 'wanwei-round-one-v1',
          decodePathPart(match[1]),
          input,
        ))
        context.sendJson(response, 200, { flag })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/sets$/, ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const studentId = readQueryPart(request, 'studentId')
        const programId = readQueryPart(request, 'programId')
        const vocabularySets = withUserDb(context, true, (db) => listVocabularySets(db, userId, studentId, programId))
        context.sendJson(response, 200, { vocabularySets })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/sets$/, async ({ request, response, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: WORD_LIST_BODY_MAX_BYTES })
      try {
        const vocabularySet = withVocabularyDbs(context, (dbs) =>
          createVocabularySetFromEntries(dbs, userId, input))
        context.sendJson(response, 201, { vocabularySet })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/sets\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const vocabularySet = withUserDb(context, true, (db) => getVocabularySet(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { vocabularySet })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('PATCH', /^\/api\/vocabulary\/sets\/([^/]+)$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 10_000 })
      try {
        const vocabularySet = withUserDb(context, false, (db) =>
          renameVocabularySet(db, userId, decodePathPart(match[1]), input))
        context.sendJson(response, 200, { vocabularySet })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/sets\/([^/]+)\/pdf$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const searchParams = new URL(request.url ?? '/', 'http://localhost').searchParams
      const accent = searchParams.get('accent')
      const kind = searchParams.get('kind') ?? 'cards'
      if (accent !== 'american' && accent !== 'british') {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_accent', message: '单词纸音标必须选择英式或美式。' })
        return
      }
      if (kind === 'word-search') {
        context.sendJson(response, 410, { error: 'vocabulary_word_search_retired', message: '圈词与拼写已停用。' })
        return
      }
      if (!isVocabularyMaterialKind(kind) && !isVocabularyPictureKind(kind) && !isVocabularyClozeKind(kind)) {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_pdf_kind', message: '下载类型无效。' })
        return
      }
      let printJobId = null
      try {
        const vocabularySet = withUserDb(context, true, (db) =>
          getVocabularySet(db, userId, decodePathPart(match[1])))
        if ((kind === 'cards' || kind === 'dictation') && vocabularySet.share?.status !== 'active') {
          throw new VocabularyStoreError(
            '请先生成二维码，再下载带二维码的单词资料。',
            409,
            'vocabulary_share_required',
          )
        }
        const { selectedEntryIds, handwritingMode } = await readOptionalVocabularyPrintOptions(request, context)
        const payload = selectVocabularyPrintEntries(buildVocabularySetPrintPayload(vocabularySet, accent), selectedEntryIds)
        if (selectedEntryIds || handwritingMode !== 'standard' || isVocabularyPictureKind(kind)) {
          printJobId = createVocabularyPrintJob(userId, {
            ...payload,
            kind,
            handwritingMode,
            shareKind: kind === 'cards' ? 'listen' : kind === 'dictation' ? 'dictation' : null,
          })
        }
        const result = await context.renderVocabularySetPdf({
          cookie: request.headers.cookie ?? '',
          ...(printJobId ? { printJobId } : { setId: vocabularySet.id }),
          accent,
          kind,
          expectedPageCount: expectedVocabularyPrintPages(payload.vocabularySet.entryCount, kind, handwritingMode),
        })
        sendVocabularyPdf(
          response,
          result.pdfBytes,
          vocabularyPdfFileName(payload.vocabularySet.title, payload.vocabularySet.entryCount, accent, kind, handwritingMode),
        )
      } catch (error) {
        sendVocabularyError(response, context, error)
      } finally {
        if (printJobId) deleteVocabularyPrintJob(printJobId)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/mark-sheets\/([^/]+)$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const sheet = withUserDb(context, false, (db) => getMarkSheet(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { sheet })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/mark-sheets\/([^/]+)\/results$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 1_500_000 })
      try {
        const sheet = withUserDb(context, false, (db) => saveMarkSheetPage(db, userId, decodePathPart(match[1]), input))
        context.sendJson(response, 200, { sheet })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/vocabulary\/students\/([^/]+)\/mark-states$/, ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const query = readQuery(request)
      try {
        const states = withUserDb(context, false, (db) =>
          getStudentMarkStates(db, userId, decodePathPart(match[1]), query.get('programId') ?? ''))
        context.sendJson(response, 200, states)
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/sets\/([^/]+)\/week-materials$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: WORD_LIST_BODY_MAX_BYTES })
      if (input.accent !== 'american' && input.accent !== 'british') {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_accent', message: '资料包必须选择英式或美式。' })
        return
      }
      try {
        const payloads = withUserDb(context, false, (db) => {
          const vocabularySet = getVocabularySet(db, userId, decodePathPart(match[1]))
          const entryIds = (Array.isArray(input.days) ? input.days : []).flatMap((day) => Array.isArray(day?.entryIds) ? day.entryIds : [])
          return buildVocabularyWeekPrintPayloads(vocabularySet, input,
            readCarriedEntries(db, userId, vocabularySet, entryIds),
            (sheet) => {
              const markSheetId = saveMarkSheet(db, userId, vocabularySet, sheet)
              return { markSheetId, markSheetUrl: `${siteOrigin(request)}/?view=vocabulary-review&markSheet=${markSheetId}` }
            })
        })
        // 只勾一种就直接给 PDF，不套一层压缩包。
        if (payloads.length === 1) {
          const [{ kinds: [kind], ...payload }] = payloads
          const hasQr = kind === 'cards' && payload.vocabularySet.share?.status === 'active'
          const printJobId = createVocabularyPrintJob(userId, { ...payload, kind, shareKind: hasQr ? 'listen' : null })
          try {
            const result = await context.renderVocabularySetPdf({
              cookie: request.headers.cookie ?? '', printJobId, accent: input.accent, kind, expectedQrCount: hasQr ? 1 : 0,
            })
            sendVocabularyPdf(response, result.pdfBytes,
              vocabularyPdfFileName(payload.vocabularySet.title, payload.vocabularySet.entryCount, input.accent, kind))
          } finally {
            deleteVocabularyPrintJob(printJobId)
          }
          return
        }
        const safeTitle = payloads[0].vocabularySet.title.replace(/[\\/:*?"<>|]/gu, ' ')
        await streamVocabularyMaterialBundle({
          request, response, context, userId, payloads, zipFileName: `${safeTitle}-按天词卡.zip`,
        })
      } catch (error) {
        if (response.headersSent) response.destroy(error instanceof Error ? error : new Error('按天词卡生成失败。'))
        else sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/sets\/([^/]+)\/materials\.zip$/, async ({ request, response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      const input = await context.readJsonBody(request, { maxBytes: 40_000 })
      if (input.accent !== 'american' && input.accent !== 'british') {
        context.sendJson(response, 400, { error: 'invalid_vocabulary_accent', message: '资料包必须选择英式或美式。' })
        return
      }
      try {
        const kinds = readVocabularyMaterialKinds(input)
        const vocabularySet = withUserDb(context, true, (db) =>
          getVocabularySet(db, userId, decodePathPart(match[1])))
        if (kinds.some((kind) => ['cards', 'dictation'].includes(kind)) && vocabularySet.share?.status !== 'active') {
          throw new VocabularyStoreError(
            '请先生成二维码，再下载全套资料。',
            409,
            'vocabulary_share_required',
          )
        }
        const payload = buildVocabularySetPrintPayload(vocabularySet, input.accent)
        const safeTitle = String(vocabularySet.title || '生词组').replace(/[\\/:*?"<>|]/gu, ' ')
        await streamVocabularyMaterialBundle({
          request,
          response,
          context,
          userId,
          payloads: [payload],
          kinds,
          zipFileName: `${safeTitle}-全套资料.zip`,
        })
      } catch (error) {
        if (response.headersSent) response.destroy(error instanceof Error ? error : new Error('生词资料包生成失败。'))
        else sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('POST', /^\/api\/vocabulary\/sets\/([^/]+)\/share$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const share = withUserDb(context, false, (db) => shareVocabularySet(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { share })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('DELETE', /^\/api\/vocabulary\/sets\/([^/]+)\/share$/, ({ response, match, context }) => {
      const userId = context.resolveDataUserId(context)
      try {
        const share = withUserDb(context, false, (db) => revokeVocabularyShare(db, userId, decodePathPart(match[1])))
        context.sendJson(response, 200, { share })
      } catch (error) {
        sendVocabularyError(response, context, error)
      }
    }),

    defineRoute('GET', /^\/api\/public\/vocabulary\/listen\/([^/]+)$/, ({ response, match, context }) => {
      const result = withUserDb(context, true, (db) => getPublicVocabularyListenResource(db, decodePathPart(match[1])))
      if (result.status === 'not_found') {
        context.sendJson(response, 404, { error: 'vocabulary_share_not_found' })
        return
      }
      if (result.status === 'revoked') {
        context.sendJson(response, 410, { error: 'vocabulary_share_revoked' })
        return
      }
      context.sendJson(response, 200, { vocabularySet: result.set })
    }),

    defineRoute('GET', /^\/api\/public\/vocabulary\/dictation\/([^/]+)$/, ({ response, match, context }) => {
      const result = withUserDb(context, true, (db) => getPublicVocabularyDictationResource(db, decodePathPart(match[1])))
      if (result.status === 'not_found') {
        context.sendJson(response, 404, { error: 'vocabulary_share_not_found' })
        return
      }
      if (result.status === 'revoked') {
        context.sendJson(response, 410, { error: 'vocabulary_share_revoked' })
        return
      }
      context.sendJson(response, 200, { vocabularySet: result.set })
    }),
  ]
}
