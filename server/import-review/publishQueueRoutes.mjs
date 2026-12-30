// 发布队列的接口（BUB-755 第 2 步）。只收导题账号，和单独软发布同一条门；只发「仅管理可见」。
import { setTimeout as sleep } from 'node:timers/promises'
import { defineRoute } from '../router/index.mjs'
import { withServerTiming } from '../serverTiming.mjs'
import { readSheet } from '../../scripts/change-sheet/sheet.mjs'
import { sha256 as changeSheetDigest } from '../../shared/paper-canonical/stable.mjs'
import { agentSoftPublishActor, agentSoftPublishInput } from './agentSoftPublish.mjs'

const MAX_JOBS = 100
const BATCH = /^[\p{L}\p{N}._-]{1,80}$/u
const MAX_SHEET_BODY = 12 * 1024 ** 2 // 单子加附件，base64；重画的图一般几百 KB
const JOB_ID = /^[a-f0-9-]{36}$/u
const refuse = (code, message, status = 400) => { throw Object.assign(new Error(message), { code, status }) }

/** 正在发的那份往记录里写的一瞬间，送审库读不了（网站读它不等锁）。交单和排队只是来查一下，等它写完再查，不让人重交（BUB-767）。 */
export async function onceFree(look, { waitMs = 5_000, pollMs = 50 } = {}) {
  for (const end = Date.now() + waitMs; ;) {
    try { return look() } catch (error) {
      if (error.code !== 'IMPORT_REVIEW_PROMOTION_BUSY' || Date.now() >= end) throw error
      await sleep(pollMs)
    }
  }
}

/** 现在就看得出不能发的，入队时当场退回，不等排到才发现。返回原因，能排就是 null。 */
export function refusedAtAdmission(store, { paperId, revisionId, bundleDigest }, actor) {
  const revision = typeof revisionId === 'string' ? store.getRevision(revisionId) : null
  if (!revision || revision.paperId !== paperId) return ['PUBLISH_QUEUE_REVISION_NOT_FOUND', '没有这份卷的这一版']
  if (revision.bundleDigest !== bundleDigest) return ['PUBLISH_QUEUE_REVISION_CHANGED', '内容摘要和服务器上的不同']
  if (revision.reviewKind !== 'candidate') return ['PUBLISH_QUEUE_NOT_CANDIDATE', '这一版不是可发布的成品']
  try {
    // The same check a publication starts with: only the latest Candidate of a paper can go out.
    store.preparePromotionOperation(paperId, 'owner_publish',
      { ...agentSoftPublishInput({ intent: 'publish', bundleDigest, rendererBuildId: revision.rendererBuildId }), revisionId }, actor)
  } catch (error) {
    if (error.code !== 'IMPORT_REVIEW_PROMOTION_STALE') throw error
    return ['PUBLISH_QUEUE_REVISION_REPLACED', '后来又送审过新版，要拿最新的一版重排']
  }
  const promotion = store.latestPromotion(paperId)
  if (promotion?.state === 'published' && promotion.targetVisibility === 'public') return ['PUBLISH_QUEUE_OWNER_PROMOTES', '这份卷已公开，新版由 Owner 转正']
  if (promotion?.state === 'published' && promotion.revisionId === revisionId) return ['PUBLISH_QUEUE_ALREADY_PUBLISHED', '这一版已经发过']
  // The service answers a second request for a version that failed with the old failure.
  if (promotion?.state === 'failed' && promotion.revisionId === revisionId) return ['PUBLISH_QUEUE_ALREADY_FAILED', '这一版发过，没发成，要重新送审一版']
  return null
}

/** 一张改动单和它的附件：格式不对、少附件、内容和名字对不上，当场退回。 */
export function readSheetUpload({ sheet, files = [] } = {}) {
  const bytes = value => typeof value === 'string' ? Buffer.from(value, 'base64') : refuse('CHANGE_SHEET_INPUT_INVALID', '单子和附件要用 base64 传')
  if (!Array.isArray(files)) refuse('CHANGE_SHEET_INPUT_INVALID', 'files 要是一个列表')
  const content = bytes(sheet)
  let read
  try { read = readSheet(content) } catch (error) {
    if (error.code !== 'CHANGE_SHEET_REFUSED') throw error
    refuse(error.code, error.message)
  }
  const given = new Map(files.map(file => [file?.name, file]))
  const attachments = read.files.map(({ name, sha256 }) => {
    const file = given.get(name)
    if (!file) refuse('CHANGE_SHEET_FILE_MISSING', `单子里用到的附件没有一起交：${name}`)
    given.delete(name)
    const body = bytes(file.content)
    if (changeSheetDigest(body) !== sha256) refuse('CHANGE_SHEET_FILE_CHANGED', `附件的内容和单子上写的不同：${name}`)
    return { name, bytes: body }
  })
  if (given.size) refuse('CHANGE_SHEET_FILE_UNKNOWN', `单子里没有用到这个附件：${[...given.keys()][0]}`)
  return { paperId: read.paperId, askedRevisionId: read.revisionId, sheetDigest: changeSheetDigest(content), sheet: content, attachments }
}

export function createPublishQueueRoutes({ getStore, getQueueStore, getQueue, getSheets = () => null, getPdfFollow = () => null }) {
  const route = (method, pattern, handle, { queue = true } = {}) => defineRoute(method, pattern, input => withServerTiming(input.response, async () => {
    const { response, context } = input
    const actor = agentSoftPublishActor(context)
    if (!actor) return context.sendJson(response, 401, { error: 'import_agent_session_required' })
    try {
      if (queue && !getQueue()) refuse('PUBLISH_QUEUE_OFF', '发布队列没有启用', 503)
      await handle(input, actor)
    } catch (error) {
      const known = Number.isInteger(error.status)
      if (!known) console.error('[publish-queue]', error)
      context.sendJson(response, known ? error.status : 500, { error: known ? error.message : '发布队列出错', code: error.code ?? 'PUBLISH_QUEUE_FAILED' })
    }
  }))
  // BUB-766: papers whose text went live before their PDFs. Listing and saying how the work goes; the queue may be off.
  const followRoute = (method, pattern, handle) => route(method, pattern, async input => {
    const follow = getPdfFollow()
    if (!follow) refuse('PDF_FOLLOW_UNAVAILABLE', '没有「PDF 落后」的记录', 503)
    await handle(input, follow)
  }, { queue: false })
  const body = ({ request, context }, maxBytes = 1024) => context.readJsonBody(request, { maxBytes })

  const sheetsOpen = () => {
    const sheets = getSheets()
    if (!sheets?.on()) refuse('CHANGE_SHEETS_OFF', '服务器现在不收改动单', 503)
    return sheets
  }

  return [
    followRoute('GET', /^\/api\/import-agent-reviews\/pdf-follow$/, ({ response, context }, follow) => {
      context.sendJson(response, 200, { papers: follow.behind() })
    }),
    followRoute('POST', /^\/api\/import-agent-reviews\/pdf-follow\/([^/]+)$/, async (input, follow) => {
      const { state, reason } = await body(input) ?? {}
      const paper = await follow.mark(decodeURIComponent(input.match[1]), state, typeof reason === 'string' && reason ? reason.slice(0, 200) : null)
      if (!paper) refuse('PDF_FOLLOW_NOT_BEHIND', '这份卷的 PDF 没有落后', 404)
      input.context.sendJson(input.response, 200, { paper })
    }),
    route('GET', /^\/api\/import-agent-reviews\/publish-queue\/change-sheets$/, ({ request, response, context }) => {
      const batch = new URL(request.url || '/', 'http://local').searchParams.get('batch')
      context.sendJson(response, 200, { ...getQueue().status(), changeSheets: getQueueStore().sheets.list({ batch }) })
    }),
    route('POST', /^\/api\/import-agent-reviews\/publish-queue\/change-sheets$/, async (input, actor) => {
      const { files } = sheetsOpen()
      const { batch, ...upload } = await body(input, MAX_SHEET_BODY) ?? {}
      if (typeof batch !== 'string' || !BATCH.test(batch)) refuse('CHANGE_SHEET_INPUT_INVALID', 'batch 要是 1 到 80 个字的名字')
      const { paperId, askedRevisionId, sheetDigest, sheet, attachments } = readSheetUpload(upload)
      if ((await onceFree(() => getStore().getRevision(askedRevisionId)))?.paperId !== paperId) refuse('CHANGE_SHEET_REVISION_NOT_FOUND', '没有这份卷的这一版')
      const rows = getQueueStore().sheets
      // 先存盘再进表：表里有的单子，盘上一定有。已经在做的那张不去碰它的文件。
      const saved = !rows.isOpen(sheetDigest)
      if (saved) files.save(sheetDigest, sheet, attachments)
      const { added, sheet: row } = rows.add({ sheetDigest, batch, paperId, askedRevisionId, actor })
      if (saved && !added) files.remove(sheetDigest)
      input.context.sendJson(input.response, 200, { status: added ? 'queued' : 'already_there', changeSheet: rows.withJob(row), queue: getQueue().status() })
    }),
    route('POST', /^\/api\/import-agent-reviews\/publish-queue\/change-sheets\/([^/]+)\/cancel$/, input => {
      const rows = getQueueStore().sheets, sheet = JOB_ID.test(input.match[1]) ? rows.get(input.match[1]) : null
      if (!sheet) refuse('CHANGE_SHEET_NOT_FOUND', '没有这张改动单', 404)
      if (!rows.cancel(sheet.id)) refuse('CHANGE_SHEET_STATE', `这张改动单现在是 ${sheet.state}，不能撤${sheet.jobId ? `；要撤就撤它排的发布任务 ${sheet.jobId}` : ''}`, 409)
      getSheets()?.files.remove(sheet.sheetDigest)
      input.context.sendJson(input.response, 200, { changeSheet: rows.withJob(rows.get(sheet.id)) })
    }),
    route('GET', /^\/api\/import-agent-reviews\/publish-queue$/, ({ request, response, context }) => {
      const query = new URL(request.url || '/', 'http://local').searchParams
      context.sendJson(response, 200, { ...getQueue().status(), jobs: getQueueStore().list({
        batch: query.get('batch'), state: query.get('state'), needsFollowUp: query.get('followUp') === 'pending' }) })
    }),
    route('POST', /^\/api\/import-agent-reviews\/publish-queue\/jobs$/, async (input, actor) => {
      const { batch, jobs } = await body(input, 64 * 1024) ?? {}
      if (typeof batch !== 'string' || !BATCH.test(batch)) refuse('PUBLISH_QUEUE_INPUT_INVALID', 'batch 要是 1 到 80 个字的名字')
      if (!Array.isArray(jobs) || !jobs.length || jobs.length > MAX_JOBS) refuse('PUBLISH_QUEUE_INPUT_INVALID', `一次排 1 到 ${MAX_JOBS} 份`)
      const results = []
      for (const job of jobs) {
        const { paperId, revisionId, bundleDigest } = job ?? {}
        const refused = await onceFree(() => refusedAtAdmission(getStore(), { paperId, revisionId, bundleDigest }, actor))
        if (refused) { results.push({ paperId, revisionId, status: 'refused', code: refused[0], reason: refused[1] }); continue }
        const { added, conflict, job: queued } = getQueueStore().add({ batch, target: { kind: 'paper', id: paperId }, revisionId, bundleDigest, actor })
        results.push({ paperId, revisionId, status: added ? 'queued' : conflict ? 'conflict' : 'already_queued', job: queued })
      }
      input.context.sendJson(input.response, 200, { results, ...getQueue().status() })
    }),
    route('POST', /^\/api\/import-agent-reviews\/publish-queue\/(pause|resume)$/, async (input, actor) => {
      const { reason } = await body(input) ?? {}
      if (input.match[1] === 'resume') getQueue().resume(actor)
      else getQueue().pause(actor, typeof reason === 'string' && reason ? reason.slice(0, 200) : '手动停下')
      input.context.sendJson(input.response, 200, getQueue().status())
    }),
    route('POST', /^\/api\/import-agent-reviews\/publish-queue\/jobs\/([^/]+)\/(cancel|followed-up)$/, async (input) => {
      const [, id, action] = input.match
      const job = JOB_ID.test(id) ? getQueueStore().get(id) : null
      if (!job) refuse('PUBLISH_QUEUE_JOB_NOT_FOUND', '没有这件任务', 404)
      const changed = action === 'cancel' ? getQueueStore().cancel(id) : getQueueStore().followedUp(id)
      if (!changed) refuse('PUBLISH_QUEUE_JOB_STATE', `这件任务现在是 ${job.state}，不能这样改`, 409)
      input.context.sendJson(input.response, 200, { job: getQueueStore().get(id) })
    }),
  ]
}
