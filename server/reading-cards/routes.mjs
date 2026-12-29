// 阅读小卡接口（BUB-647）：
//   GET /api/reading-cards?paperId=   当前请求看得到的那份卷的小卡；看不到、没有卡都是空数组。出处只留给审稿，不发。
//                                     titleFont 是这些标题的字体的编号，标题全是英文时没有
//   GET /api/reading-cards/title-font/:id.otf?paperId=   标题字体（titleFont.mjs）；编号和现在这份卷的对不上是 404
//   PUT /api/reading-cards/:paperId   整份写入一卷（Owner 或导题 Agent 账号），见 store.mjs 的 writePaper
//   GET /api/reading-cards/papers     哪些卷有小卡、各几张，全站的共用条目和它们的配图（同上，只给 Owner 或导题 Agent 账号）
//   PUT /api/reading-cards/pictures   写一批配图（BUB-695，同上），见 pictures.mjs 的 write
//   GET /api/reading-cards/pictures/:id.svg   一张配图，登录就能看；地址带内容指纹，换图就换地址
//   GET /api/reading-cards/:paperId   存着的原样，形状同 PUT 的内容（同上）
import { publicErrorMessage } from '../publicError.mjs'
import { runNamed } from '../observability.mjs'
import { defineRoute } from '../router/index.mjs'
import { titleFontBytes, titleFontId } from './titleFont.mjs'

const UPLOAD_MAX_BYTES = 2_000_000
const PICTURES_MAX_BYTES = 4_000_000

function sendError(context, response, error) {
  const status = error.status || (error instanceof URIError ? 400 : 500)
  context.sendJson(response, status, { error: status >= 500 ? publicErrorMessage(error) : error.message })
}

async function readCards({ response, context, url }) {
  response.setHeader('cache-control', 'private, no-store')
  if (!context.readingCardsStore) {
    context.sendJson(response, 503, { error: '阅读小卡存储未启用' })
    return
  }
  const paperId = url.searchParams.get('paperId') || ''
  try {
    const cards = context.readingCardsStore.readForPaper(paperId)
    const titleFont = titleFontId(cards)
    context.sendJson(response, 200, { paperId, cards, ...(titleFont ? { titleFont } : {}) })
  } catch (error) {
    sendError(context, response, error)
  }
}

/** 只切当前请求看得到的那几张卡的标题，看不到的卡的字也不带出去。 */
async function readTitleFont({ response, match, context, url }) {
  try {
    const cards = context.readingCardsStore?.readForPaper(url.searchParams.get('paperId') || '') ?? []
    if (titleFontId(cards) !== match[1]) {
      context.sendJson(response, 404, { error: '没有这份标题字体' })
      return
    }
    const bytes = await titleFontBytes(cards)
    response.writeHead(200, {
      'content-type': 'font/otf', 'content-length': bytes.length, 'x-content-type-options': 'nosniff',
      // 员工读还没公开的卷时，读卡那一步已经写明不许存，照它的。
      'cache-control': response.getHeader('cache-control') ?? 'private, max-age=31536000, immutable',
    })
    response.end(bytes)
  } catch (error) {
    sendError(context, response, error)
  }
}

/** 管卡的接口：不是 Owner 或导题 Agent 账号、存储没开，都在这里回掉。 */
function refused({ response, context }) {
  const session = context.session
  const allowed = (session?.role === 'owner' && session?.accountKind === 'human') || session?.accountKind === 'import_agent'
  if (context.authMode === 'enforced' && !allowed) context.sendJson(response, 403, { error: 'forbidden' })
  else if (!context.readingCardsStore) context.sendJson(response, 503, { error: '阅读小卡存储未启用' })
  else return false
  return true
}

async function listPapers({ response, context }) {
  if (refused({ response, context })) return
  try {
    context.sendJson(response, 200, {
      papers: runNamed('reading-cards:papers', () => context.readingCardsStore.listPapers()),
      concepts: runNamed('reading-cards:concepts', () => context.readingCardsStore.readConcepts()),
      pictures: runNamed('reading-cards:picture-list', () => context.readingCardsStore.listPictures()),
    })
  } catch (error) {
    sendError(context, response, error)
  }
}

async function readStored({ response, match, context }) {
  if (refused({ response, context })) return
  try {
    const stored = context.readingCardsStore.readStored(decodeURIComponent(match[1]))
    if (stored) context.sendJson(response, 200, stored)
    else context.sendJson(response, 404, { error: '这份卷没有阅读小卡' })
  } catch (error) {
    sendError(context, response, error)
  }
}

async function receive({ request, response, context }, maxBytes, write) {
  if (refused({ response, context })) return
  let body
  try {
    body = await context.readJsonBody(request, { maxBytes })
  } catch (error) {
    context.sendJson(response, 400, { error: error.message || '请求不对' })
    return
  }
  try {
    context.sendJson(response, 200, { ok: true, ...write(body) })
  } catch (error) {
    sendError(context, response, error)
  }
}

const upload = input => receive(input, UPLOAD_MAX_BYTES, body => runNamed('reading-cards:write-paper', () => input.context.readingCardsStore.writePaper(decodeURIComponent(input.match[1]), body)))
const uploadPictures = input => receive(input, PICTURES_MAX_BYTES, body => runNamed('reading-cards:write-pictures', () => input.context.readingCardsStore.writePictures(body)))

async function readPicture({ response, match, context }) {
  const bytes = runNamed('reading-cards:read-picture', () => context.readingCardsStore?.readPicture(match[1]))
  if (!bytes) {
    context.sendJson(response, 404, { error: '没有这张图' })
    return
  }
  response.writeHead(200, {
    'content-type': 'image/svg+xml; charset=utf-8', 'content-length': bytes.length, 'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
  })
  response.end(bytes)
}

export function createReadingCardsRoutes() {
  return [
    defineRoute('GET', /^\/api\/reading-cards$/, readCards),
    defineRoute('GET', /^\/api\/reading-cards\/papers$/, listPapers),
    defineRoute('GET', /^\/api\/reading-cards\/pictures\/([0-9a-f]{32})\.svg$/, readPicture),
    defineRoute('PUT', /^\/api\/reading-cards\/pictures$/, uploadPictures),
    defineRoute('GET', /^\/api\/reading-cards\/([^/]+)$/, readStored),
    defineRoute('PUT', /^\/api\/reading-cards\/([^/]+)$/, upload),
    defineRoute('GET', /^\/api\/reading-cards\/title-font\/([0-9a-f]{32})\.otf$/, readTitleFont),
  ]
}
