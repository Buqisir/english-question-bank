// POST /api/client-log（BUB-639）：页面报错和卡顿。不登录也能写，因为学生扫码听写页不登录，而网差的学生多半在那里。
// 所以：按来源地址和全站两层限速、限大小、只收下面的字段、单日文件有上限。来源地址只在内存里限速用，不写日志。
// 页面发来的字一律不信：报错信息里的网址、路径、编号、引号里的内容都在这里去掉再写。
import { routeTemplate } from '../observability.mjs'
import { loginSourceAddress } from '../auth/loginThrottle.mjs'
import { defineRoute } from '../router/index.mjs'
import { createGroupSearchRateLimiter } from '../search/groupSearchIndex.mjs'
import { maskPersonalText } from '../search/searchQueryLog.mjs'
import { readPaperId } from './improvementLog.mjs'

export const CLIENT_LOG_PATH = '/api/client-log'
export const CLIENT_LOG_MAX_EVENTS = 20
const BODY_MAX_BYTES = 32_000
const MESSAGE_MAX_CHARS = 200
const MAX_MS = 600_000
const VISIT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ERROR_NAME = /^[A-Za-z][A-Za-z]{0,59}$/
const SCRIPT_POSITION = /^(?:[\w.-]{1,60}\/){0,8}[\w.-]{1,100}\.(?:m?js|tsx?):\d{1,7}:\d{1,7}$/
const CHUNK_FILE = /^[\w.-]{1,100}\.(?:m?js|css|tsx?)$/
// 页面名只认这些（App.tsx 的 displayedAppView 和 main.tsx 里先分走的页），别的记 other。
export const CLIENT_LOG_VIEWS = new Set([
  'home', 'admin', 'textbook', 'paper-browse', 'paper-vocabulary', 'detail', 'deck', 'browse', 'draft-paper',
  'vocabulary-notebook', 'word-review', 'vocabulary-review', 'vocabulary-dictation-workbench', 'vocabulary-practice',
  'my-space', 'listening-notebook', 'mistakes', 'listening-today', 'listening-replay', 'word', 'word-frequency',
  'grammar-points', 'copybook', 'ops-review', 'listening-notebook-share', 'listening-dictation', 'listening-dictation-play',
  'vocabulary-listen', 'vocabulary-dictation',
])

/** 报错信息只留说明问题的部分：网址只留脚本文件名，路径、编号、引号里不是标识符的内容都换掉。 */
export function cleanErrorMessage(message) {
  let text = String(message).slice(0, 2_000).replace(/\s+/g, ' ').trim()
  // JSON 解析报错会带一截正文（"The old man"... is not valid JSON），引号还可能不成对：从第一个引号起都不要。
  if (/JSON/.test(text)) text = text.replace(/["“].*$/u, '…')
  text = text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`)]+/giu, url => /\/([\w.-]+\.(?:m?js|css|tsx?))(?:[?#:]|$)/.exec(url)?.[1] ?? '[网址]')
    .replace(/(["“`'])([^"“”`']*)(["”`'])/gu, (_all, open, inner, close) => (/^[A-Za-z_$][\w$.]{0,39}$/.test(inner) ? `${open}${inner}${close}` : `${open}…${close}`))
    .replace(/(?:\/[^\s/"'`)]+){2,}\/?|\?[\w-]+=\S*/gu, '[路径]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/giu, '[编号]')
    // 分享码、短码：字母和数字混写的一串。
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{6,}\b/gu, '[编号]')
  return maskPersonalText(text).slice(0, MESSAGE_MAX_CHARS)
}

/** 校验一条；不合格返回 null。pathTemplate 把接口路径换成路由的样子（编号变 :p），认不出的记 other。 */
function parseEvent(event, pathTemplate) {
  if (!event || typeof event !== 'object') return null
  const paperId = readPaperId(event.paperId)
  const place = { view: CLIENT_LOG_VIEWS.has(event.view) ? event.view : 'other', ...(paperId ? { paperId } : {}) }
  const apiPath = () => pathTemplate(typeof event.path === 'string' ? event.path.slice(0, 500) : '')
  switch (event.event) {
    case 'error':
      return {
        event: 'error', ...place,
        name: ERROR_NAME.test(event.name || '') ? event.name : 'Error',
        message: cleanErrorMessage(typeof event.message === 'string' ? event.message : ''),
        ...(SCRIPT_POSITION.test(event.at || '') ? { at: event.at } : {}),
      }
    case 'chunk':
      return { event: 'chunk', ...place, file: CHUNK_FILE.test(event.file || '') ? event.file : 'unknown' }
    case 'network':
      return { event: 'network', ...place, path: apiPath() }
    case 'slow':
      if (!['lcp', 'inp', 'api'].includes(event.kind) || !Number.isInteger(event.ms) || event.ms < 1 || event.ms > MAX_MS) return null
      return { event: 'slow', ...place, kind: event.kind, ms: event.ms, ...(event.kind === 'api' ? { path: apiPath() } : {}) }
    default:
      return null
  }
}

/** 返回要写的几条；请求本身不合格抛 { status: 400 }，单条不合格的跳过。 */
export function parseClientLogBatch(body, { pathTemplate = () => 'other' } = {}) {
  const fail = message => { throw Object.assign(new Error(message), { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求体必须是对象')
  if (typeof body.visit !== 'string' || !VISIT.test(body.visit)) fail('visit 格式不对')
  if (!Array.isArray(body.events) || !body.events.length || body.events.length > CLIENT_LOG_MAX_EVENTS) fail('events 条数不对')
  const base = { visit: body.visit, device: body.device === 'phone' ? 'phone' : 'desktop' }
  return body.events.map(event => parseEvent(event, pathTemplate)).filter(Boolean).map(event => ({ ...base, ...event }))
}

/** 拿真实路由表当白名单：编号、分享码不会漏进日志。 */
export function createPathTemplate(listRoutes) {
  return path => {
    if (path.startsWith('/paper-assets/')) return '/paper-assets/'
    const route = listRoutes().find(item => item.pattern.test(path))
    return route ? routeTemplate(route.pattern) : 'other'
  }
}

export function createClientLogRoutes({ listRoutes, perSource = 60, perSite = 300, now } = {}) {
  const sourceLimiter = createGroupSearchRateLimiter({ perMinute: perSource, now })
  const siteLimiter = createGroupSearchRateLimiter({ perMinute: perSite, now })
  const pathTemplate = createPathTemplate(listRoutes)
  return [defineRoute('POST', /^\/api\/client-log$/, async ({ request, response, context }) => {
    if (!sourceLimiter(loginSourceAddress(request) ?? 'local') || !siteLimiter('site')) {
      context.sendJson(response, 429, { error: '报得太频繁了。' })
      return
    }
    // 只收 JSON：别的网站要让访客的浏览器往这里发，就得先过跨域预检，而这里不放行。
    if (!String(request.headers?.['content-type'] || '').toLowerCase().startsWith('application/json')) {
      context.sendJson(response, 415, { error: '只收 JSON' })
      return
    }
    let entries
    try {
      entries = parseClientLogBatch(await context.readJsonBody(request, { maxBytes: BODY_MAX_BYTES }), { pathTemplate })
    } catch (error) {
      if (!response.destroyed) context.sendJson(response, error.status || 400, { error: error.message })
      return
    }
    const enabled = context.improvementLog?.enabled === true
    if (enabled) void context.improvementLog.clientEvents(context, entries)
    // enabled: false 时页面这次打开就不再发。
    context.sendJson(response, 202, { ok: true, enabled })
  })]
}
