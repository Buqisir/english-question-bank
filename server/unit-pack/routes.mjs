// 教材单元包接口（BUB-385，格式 docs/cuts/unit-pack/pack-v1.md）：
//   GET /api/unit-packs?edition=pep-2019            目录：这个人看得到的单元（轻字段，不带句子）
//   GET /api/unit-packs/:unitKey?edition=pep-2019   一个单元的整包，句子、题、听力句、话题配套按来源卷当前可见性滤过
//   PUT /api/unit-packs/:unitKey?edition=pep-2019   导题账号或 Owner 上传一个单元（校验后原子写）
//   POST /api/unit-packs/:unitKey/practice           一键出纸（BUB-386）：按练法和题数从这个人看得到的包里挑题，
//        新建一份草稿卷（默认）或加进当前草稿卷，块 kind = unit-pack-practice；dryRun 只回挑出的题数不写。
// 整包 visibility=staff 时只有 staff（Owner）看得到，普通会员目录里没有、整包 404。
// 一键出纸（BUB-386）从 readVisibleUnitPack 取同一份滤过的包，不另读文件。
import { publicErrorMessage } from '../publicError.mjs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { chromiumPoolStatus } from '../draft-paper/chromiumPool.mjs'
import { defineRoute } from '../router/index.mjs'
import { UNIT_PACK_EDITIONS, UNIT_PACK_MAX_BYTES, UnitPackError, presentUnitPack } from './store.mjs'
import { UNIT_PRACTICE_KIND, normalizePracticePayload, selectPracticeEntries } from './practice.mjs'
import { UNIT_PRACTICE_FIT_PRINT_OPTIONS, fitPracticeByLayout, practiceFitDraft } from './practiceFit.mjs'

export const UNIT_PACK_API_VERSION = 'unit-pack-api-v1'
const DEFAULT_EDITION = UNIT_PACK_EDITIONS[0]

/** staff = Owner 本人（和发布可见性里的 staff 同一口径）；本机不强制登录时也算。 */
export function unitPackStaffViewer(context) {
  return context.authMode !== 'enforced'
    || (context.session?.role === 'owner' && context.session?.accountKind === 'human')
}

function uploader(context) {
  return unitPackStaffViewer(context) || context.session?.accountKind === 'import_agent'
}

/** 来源卷当前对这个人可读才算看得到；测试可经 context.unitPackPublicationReader 换一个读者。 */
function paperVisibility(context) {
  const reader = (context.unitPackPublicationReader ?? requestPublicationReader)()
  const memo = new Map()
  return paperId => {
    // 拿不到读者（不在请求里）就一律当看不到：出错时拦下，不放行。
    if (!reader) return false
    if (!memo.has(paperId)) memo.set(paperId, Boolean(reader.assetPublication(paperId)))
    return memo.get(paperId)
  }
}

/** 路径里的单元名；解不开的（%E0 之类）当没有这个单元。 */
function unitKeyOf(match) {
  try {
    return decodeURIComponent(match[1])
  } catch {
    throw new UnitPackError('这个单元暂时打不开。', 404, 'UNIT_PACK_NOT_FOUND')
  }
}

function editionOf(url) {
  const edition = url.searchParams.get('edition') ?? DEFAULT_EDITION
  if (!UNIT_PACK_EDITIONS.includes(edition)) throw new UnitPackError('没有这个教材版本', 404, 'UNIT_PACK_NOT_FOUND')
  return edition
}

function storeOf(context) {
  if (!context.unitPackStore) throw new UnitPackError('单元包存储未启用', 503, 'UNIT_PACK_UNAVAILABLE')
  return context.unitPackStore
}

const packAllowed = (context, visibility) => visibility === 'public' || unitPackStaffViewer(context)

/** 这个人能看的一个单元（滤过来源卷）；看不到或没有就 null。 */
export function readVisibleUnitPack(context, unitKey, edition = DEFAULT_EDITION) {
  const pack = storeOf(context).read(edition, unitKey)
  if (!pack || !packAllowed(context, pack.visibility)) return null
  return presentUnitPack(pack, paperVisibility(context))
}

function fail(context, response, error) {
  const status = error.status || 500
  context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message, code: error.code })
}

function catalog({ response, context, url }) {
  response.setHeader('cache-control', 'private, no-store')
  try {
    const edition = editionOf(url)
    const units = storeOf(context).list(edition).filter(unit => packAllowed(context, unit.visibility))
    context.sendJson(response, 200, { apiVersion: UNIT_PACK_API_VERSION, edition, units })
  } catch (error) {
    fail(context, response, error)
  }
}

function unitPack({ response, context, url, match }) {
  response.setHeader('cache-control', 'private, no-store')
  try {
    const pack = readVisibleUnitPack(context, unitKeyOf(match), editionOf(url))
    if (!pack) throw new UnitPackError('这个单元暂时打不开。', 404, 'UNIT_PACK_NOT_FOUND')
    context.sendJson(response, 200, { apiVersion: UNIT_PACK_API_VERSION, pack })
  } catch (error) {
    fail(context, response, error)
  }
}

async function upload({ request, response, context, url, match }) {
  if (!uploader(context)) {
    context.sendJson(response, 403, { error: 'forbidden' })
    return
  }
  let body
  try {
    body = await context.readJsonBody(request, { maxBytes: UNIT_PACK_MAX_BYTES })
  } catch (error) {
    // 超过 2 MB 回 413，JSON 不对回 400（读请求体的错误不带状态，按信息分）。
    const status = /too large/i.test(String(error?.message)) ? 413 : 400
    context.sendJson(response, status, { error: error.message || '请求不对' })
    return
  }
  try {
    const result = storeOf(context).write(editionOf(url), unitKeyOf(match), body)
    context.sendJson(response, 200, { ok: true, ...result })
  } catch (error) {
    fail(context, response, error)
  }
}

/** 单元名做新草稿卷的卷名：「必修第一册 Unit 1 单元词汇练习」。 */
function practiceTitle(pack) {
  const unit = pack.unit ?? {}
  return [unit.book, unit.unit, '单元词汇练习'].filter(Boolean).join(' ')
}

const PRACTICE_TARGETS = ['new', 'current']
// 正在用排版器量一页放几道的人（dryRun 每人同时只量一次）。
const measuringUsers = new Set()

async function practice({ request, response, context, url, match }) {
  response.setHeader('cache-control', 'private, no-store')
  let body
  try {
    body = await context.readJsonBody(request, { maxBytes: 20_000 })
  } catch (error) {
    context.sendJson(response, 400, { error: error.message || '请求不对' })
    return
  }
  try {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UnitPackError('请求不对', 400, 'UNIT_PRACTICE_INVALID')
    const userId = context.resolveDataUserId(context)
    const edition = editionOf(url)
    const unitKey = unitKeyOf(match)
    const pack = readVisibleUnitPack(context, unitKey, edition)
    if (!pack) throw new UnitPackError('这个单元暂时打不开。', 404, 'UNIT_PACK_NOT_FOUND')
    const dryRun = body.dryRun === true
    const target = body.target ?? 'new'
    if (!dryRun && !PRACTICE_TARGETS.includes(target)) throw new UnitPackError('放到哪里无效', 400, 'UNIT_PRACTICE_INVALID')
    const wordKeys = body.wordKeys === undefined ? undefined : body.wordKeys
    if (wordKeys !== undefined && (!Array.isArray(wordKeys) || wordKeys.length > 200 || wordKeys.some(key => typeof key !== 'string'))) {
      throw new UnitPackError('词表无效', 400, 'UNIT_PRACTICE_INVALID')
    }
    // 先按老师要的题数全挑出来，再用真排版量高度裁到一页（Fable 12-10 第三轮）；排版器忙或出错时退回估算行数。
    const all = selectPracticeEntries(pack, { counts: body.counts, wordKeys, onePage: false })
    const store = context.draftPaperStore
    // dryRun 只是面板上的预判：排版器正忙或这个人已有一次在量，就直接用估算，不去排队占别人导出的位置。
    const measureNow = !dryRun || (chromiumPoolStatus().queue === 0 && !measuringUsers.has(userId))
    let fitted = null
    if (measureNow) {
      measuringUsers.add(userId)
      try {
        fitted = await fitPracticeByLayout(all.entries, { unitKey, edition, nameLine: body.nameLine !== false,
          buildHtml: payload => store.buildDraftPrintHtml(practiceFitDraft(practiceTitle(pack), payload), UNIT_PRACTICE_FIT_PRINT_OPTIONS) })
      } finally {
        measuringUsers.delete(userId)
      }
    }
    fitted ??= selectPracticeEntries(pack, { counts: body.counts, wordKeys, headLines: body.nameLine !== false ? 1 : 0 })
    const { entries, trimmedForPage } = fitted
    const { counts, shortBy } = all
    const summary = { counts, picked: entries.length, shortBy, trimmedForPage, measured: fitted.measured === true }
    if (dryRun) {
      context.sendJson(response, 200, { apiVersion: UNIT_PACK_API_VERSION, ...summary })
      return
    }
    if (!entries.length) throw new UnitPackError('这个单元暂时没有能出的题。', 422, 'UNIT_PRACTICE_EMPTY')
    const payload = normalizePracticePayload({ unitKey, edition, entries, answersAtEnd: body.answersAtEnd === true, nameLine: body.nameLine !== false })
    let result
    try {
      result = target === 'current'
        ? store.addBlockToCurrentDraftPaper(userId, { kind: UNIT_PRACTICE_KIND, payload })
        : store.createDraftPaperWithBlock(userId, { title: practiceTitle(pack), kind: UNIT_PRACTICE_KIND, payload })
    } catch (error) {
      // 草稿卷 store 的错误没带状态码：编辑冲突 409、块内容不对 400，其余照旧 500。
      if (error?.code === 'DRAFT_EDIT_CONFLICT') throw new UnitPackError('草稿卷刚被改过，请再试一次。', 409, error.code)
      if (error?.code === 'DRAFT_BLOCK_INVALID') throw new UnitPackError(error.message, 400, error.code)
      throw error
    }
    context.sendJson(response, 201, { apiVersion: UNIT_PACK_API_VERSION, ...summary, target,
      draftPaperId: result.draftPaper.id, addedBlockId: result.addedBlockId })
  } catch (error) {
    fail(context, response, error)
  }
}

export function createUnitPackRoutes() {
  return [
    defineRoute('POST', /^\/api\/unit-packs\/([^/]+)\/practice$/, practice),
    defineRoute('GET', /^\/api\/unit-packs$/, catalog),
    defineRoute('GET', /^\/api\/unit-packs\/([^/]+)$/, unitPack),
    defineRoute('PUT', /^\/api\/unit-packs\/([^/]+)$/, upload),
  ]
}
