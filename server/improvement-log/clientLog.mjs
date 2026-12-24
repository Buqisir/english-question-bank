// POST /api/client-log（BUB-639）：页面报错和卡顿。不登录也能写，因为学生扫码听写页不登录，而网差的学生多半在那里。
// 所以：按来源地址和全站两层限速、限大小、只收下面的字段、单日文件有上限。来源地址只在内存里限速用，不写日志。
// 页面发来的字一律不信：报错信息只认固定句式，接口地址只写路由的样子。
import { routeTemplate } from '../observability.mjs'
import { loginSourceAddress } from '../auth/loginThrottle.mjs'
import { defineRoute } from '../router/index.mjs'
import { createGroupSearchRateLimiter } from '../search/groupSearchIndex.mjs'
import { readPaperId } from './improvementLog.mjs'

export const CLIENT_LOG_PATH = '/api/client-log'
export const CLIENT_LOG_MAX_EVENTS = 20
const BODY_MAX_BYTES = 32_000
const MESSAGE_MAX_CHARS = 300
// 一个来源一天最多写这么多，免得它一家把当天的 5 MB 占满。
const SOURCE_DAILY_BYTES = 1_000_000
const STAMP_BYTES = 60 // 写的时候每条还要加时间和账号类型
const MAX_SOURCES = 10_000
const MAX_MS = 600_000
const VISIT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ERROR_NAME = /^(?:[A-Z][A-Za-z]{0,50})?Error$/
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

// 报错信息只认下面这些浏览器和 React 的固定句式，其余一律不留原话（只剩报错名和代码位置）：
// 信息是自由文字，可能带学生姓名、草稿卷标题、分享码或正文，靠挑掉敏感字洗不干净（BUB-639 审查）。
// 句式里的名字（$1、$2）是代码里的变量名；带数字的、全大写的可能是分享码，换成 …。
const NAMED = String.raw`([A-Za-z_$][\w$.]{0,59})`
const ENGINE_MESSAGES = [
  [String.raw`Cannot (read|set) properties of (undefined|null)(?: \((?:reading|setting) '${NAMED}'\))?`, (_all, verb, nothing, name) => `Cannot ${verb} properties of ${nothing}${name ? ` '${codeName(name)}'` : ''}`],
  [String.raw`(undefined|null) is not an object(?: \(evaluating '${NAMED}'\))?`, (_all, nothing, name) => `${nothing} is not an object${name ? ` '${codeName(name)}'` : ''}`],
  [String.raw`can't access property "${NAMED}"`, (_all, name) => `can't access property '${codeName(name)}'`],
  [String.raw`Cannot access '${NAMED}' before initialization`, (_all, name) => `Cannot access '${codeName(name)}' before initialization`],
  [String.raw`Can't find variable: ${NAMED}$`, (_all, name) => `${codeName(name)} is not defined`],
  [String.raw`${NAMED} is (not defined|not a function|not a constructor|not iterable|undefined|null)(?![\w ])`, (_all, name, what) => `${codeName(name)} is ${what}`],
  [String.raw`Failed to execute '([a-z][A-Za-z]{1,40})' on '([A-Z][A-Za-z]{1,40})'`, (_all, method, owner) => `Failed to execute '${method}' on '${owner}'`],
  [String.raw`Minified React error #(\d{1,4});`, (_all, code) => `Minified React error #${code}`],
  // 接口报错（ApiError）：只留状态和错误码，不留服务器原话。
  [String.raw`HTTP (\d{3})(?: ([A-Z]+(?:_[A-Z0-9]+)+))?(?![\w])`, (_all, status, code) => `HTTP ${status}${code ? ` ${code.slice(0, 60)}` : ''}`],
  [String.raw`(Maximum call stack size exceeded|too much recursion|Assignment to constant variable|Invalid array length|Failed to fetch|Load failed|NetworkError when attempting to fetch resource)`, (_all, text) => text],
].map(([source, write]) => [new RegExp(`^${source}`), write])
const codeName = name => (name.split('.').some(part => /\d|^[A-Z]{4,}$/.test(part)) ? '…' : name)

/** 认得的句式写成固定样子；认不出的返回空串。 */
export function knownErrorMessage(message) {
  const text = String(message).slice(0, MESSAGE_MAX_CHARS).replace(/^Uncaught (?:\w+: )?/, '')
  // JSON 解析报错会带一截正文。
  if (/\bJSON\b/.test(text)) return 'JSON parse error'
  for (const [pattern, write] of ENGINE_MESSAGES) {
    const match = pattern.exec(text)
    if (match) return write(...match)
  }
  return ''
}

const validMs = ms => Number.isInteger(ms) && ms >= 1 && ms <= MAX_MS

/** 校验一条；不合格返回 null。pathTemplate 把接口路径换成路由的样子（编号变 :p），认不出的记 other。 */
function parseEvent(event, pathTemplate) {
  if (!event || typeof event !== 'object') return null
  const paperId = readPaperId(event.paperId)
  const place = { view: CLIENT_LOG_VIEWS.has(event.view) ? event.view : 'other', ...(paperId ? { paperId } : {}) }
  const apiPath = () => pathTemplate(typeof event.path === 'string' ? event.path.slice(0, 500) : '')
  switch (event.event) {
    case 'error': {
      const message = knownErrorMessage(typeof event.message === 'string' ? event.message : '')
      return {
        event: 'error', ...place,
        name: ERROR_NAME.test(event.name || '') ? event.name : 'Error',
        ...(message ? { message } : {}),
        ...(SCRIPT_POSITION.test(event.at || '') ? { at: event.at } : {}),
      }
    }
    case 'chunk':
      return { event: 'chunk', ...place, file: CHUNK_FILE.test(event.file || '') ? event.file : 'unknown' }
    case 'network':
      return { event: 'network', ...place, path: apiPath() }
    case 'slow':
      if (!['lcp', 'inp', 'api'].includes(event.kind) || !validMs(event.ms)) return null
      return { event: 'slow', ...place, kind: event.kind, ms: event.ms, ...(event.kind === 'api' ? { path: apiPath() } : {}) }
    case 'audio': {
      const { kind, ms } = event
      if (kind === 'failed') return { event: 'audio', ...place, kind }
      return kind === 'buffering' && validMs(ms) ? { event: 'audio', ...place, kind, ms } : null
    }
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

function createDailyByteLimiter({ maxBytes, now = () => Date.now() }) {
  let day = null
  const used = new Map()
  return (key, bytes) => {
    const today = Math.floor(now() / 86_400_000)
    if (day !== today || used.size >= MAX_SOURCES) used.clear()
    day = today
    const total = (used.get(key) || 0) + bytes
    if (total > maxBytes) return false
    used.set(key, total)
    return true
  }
}

export function createClientLogRoutes({ listRoutes, perSource = 60, perSite = 300, sourceDailyBytes = SOURCE_DAILY_BYTES, now } = {}) {
  const withinDay = createDailyByteLimiter({ maxBytes: sourceDailyBytes, now })
  const sourceLimiter = createGroupSearchRateLimiter({ perMinute: perSource, now })
  const siteLimiter = createGroupSearchRateLimiter({ perMinute: perSite, now })
  const pathTemplate = createPathTemplate(listRoutes)
  return [defineRoute('POST', /^\/api\/client-log$/, async ({ request, response, context }) => {
    // 只收 JSON：别的网站要让访客的浏览器往这里发，就得先过跨域预检，而这里不放行。
    if (!String(request.headers?.['content-type'] || '').toLowerCase().startsWith('application/json')) {
      context.sendJson(response, 415, { error: '只收 JSON' })
      return
    }
    const source = loginSourceAddress(request) ?? 'local'
    const tooMany = () => context.sendJson(response, 429, { error: '报得太频繁了。' })
    if (!sourceLimiter(source) || !siteLimiter('site')) return void tooMany()
    let entries
    try {
      entries = parseClientLogBatch(await context.readJsonBody(request, { maxBytes: BODY_MAX_BYTES }), { pathTemplate })
    } catch (error) {
      if (!response.destroyed) context.sendJson(response, error.status || 400, { error: error.message })
      return
    }
    if (!withinDay(source, Buffer.byteLength(JSON.stringify(entries)) + entries.length * STAMP_BYTES)) return void tooMany()
    const enabled = context.improvementLog?.enabled === true
    if (enabled) void context.improvementLog.clientEvents(context, entries)
    // enabled: false 时页面这次打开就不再发。
    context.sendJson(response, 202, { ok: true, enabled })
  })]
}
