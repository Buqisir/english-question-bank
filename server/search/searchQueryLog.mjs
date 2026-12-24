// 找题页的真实搜索记录（BUB-631，Owner 2026-12-23：「以后只要发出一个请求，我们就存一存」），
// 用来校正导题时写的「可能的搜法」。找题页每次提交、出了结果后报一条 search；之后从这批结果里点开、
// 加入草稿卷各报一条，用 searchId 串起来。由页面报，是因为查卷名、地区和退回本地检索的都不经过
// GET /api/search/groups。读取只走服务器上的只读脚本 scripts/search-log/export.mjs，没有网页接口。
//
// 隐私（工单方案）：不记账号、不记 IP，只记账号类型；Owner 记 owner，Agent 记 agent。visit 是页面每次打开时现取的随机号，
// 和账号无关。邮箱、手机号、连续 7 位以上数字写入前打码。贴英文找原卷的只记字数，不记原文（这里再判一次，
// 不只靠页面）。180 天后删。
import { isPastedEnglish } from '../../shared/search-log/pasted.mjs'
import { defineRoute } from '../router/index.mjs'
import { createDailyJsonLog } from './dailyJsonLog.mjs'

export const SEARCH_QUERY_TEXT_MAX_CHARS = 200
const TOP_GROUPS = 10
const MAX_COUNT = 100_000
const BODY_MAX_BYTES = 16_000
const RAW_TEXT_MAX_CHARS = 4_000
const RANDOM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TARGET_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/
const SOURCES = new Set(['server', 'local', 'locate'])
const RELAXED = new Set(['year', 'genre', 'section', 'family'])

/** 邮箱、手机号、连续 7 位以上数字换成占位。先打码再截断，免得截断把号码切成认不出的一半。 */
export function maskPersonalText(text) {
  return String(text)
    .replace(/[\w.+\-\uFF10-\uFF5A]*[@＠][\w.\-\uFF0E\uFF10-\uFF5A]+/gu, '[邮箱]')
    // 手机号：1 开头 11 位，数字之间可夹最多 3 个空白、标点、符号或看不见的字符，前面可带 86。
    .replace(/(?<!\p{Nd})(?:[8８][6６][\s\p{P}\p{S}\p{Cf}]{0,3})?[1１][\s\p{P}\p{S}\p{Cf}]{0,3}[3-9３-９](?:[\s\p{P}\p{S}\p{Cf}]{0,3}\p{Nd}){9}(?!\p{Nd})/gu, '[数字]')
    .replace(/\p{Nd}{7,}/gu, '[数字]')
}

/**
 * Owner 和 Agent 各自单独标，免得混进老师的说法，也免得 Agent 的自动搜索盖住 Owner 真人的搜索。
 * 走查用的 agent-*（如 agent-cloud）是 owner 角色的人类账号，只能靠用户名认，和 community/usageStore.mjs 同一口径。
 * 没有会话只会出现在本机免登录模式，也记 agent。
 */
export function searchLogAccountType(session) {
  if (!session || session.accountKind === 'import_agent' || session.username?.startsWith('agent-')) return 'agent'
  if (session.role === 'owner') return 'owner'
  return session.accountType === 'teacher' ? 'teacher' : 'student'
}

/** 校验页面报来的一条，返回要写的内容；不合格抛 { status: 400 }。多余的字段一律不留。 */
export function parseSearchLogEntry(body) {
  const fail = message => { throw Object.assign(new Error(message), { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求体必须是对象')
  const randomId = key => (typeof body[key] === 'string' && RANDOM_ID.test(body[key]) ? body[key] : fail(`${key} 格式不对`))
  const count = (key, min) => (Number.isInteger(body[key]) && body[key] >= min && body[key] <= MAX_COUNT ? body[key] : fail(`${key} 超出范围`))
  const base = { event: body.event, searchId: randomId('searchId'), visit: randomId('visit') }
  if (body.event === 'search') {
    if (!SOURCES.has(body.source)) fail('source 不支持')
    const raw = typeof body.query === 'string' ? body.query.trim() : ''
    if (raw.length > RAW_TEXT_MAX_CHARS) fail('query 太长')
    const pasted = body.source === 'locate' || body.pasted === true || isPastedEnglish(raw)
    if (!pasted && !raw) fail('缺少 query')
    return {
      ...base,
      ...(pasted ? { pasted: true } : { query: maskPersonalText(raw).slice(0, SEARCH_QUERY_TEXT_MAX_CHARS) }),
      queryLength: raw ? raw.length : count('queryLength', 1),
      hits: count('hits', 0),
      source: body.source,
      ...(body.weak === true ? { weak: true } : {}),
      relaxed: (Array.isArray(body.relaxed) ? body.relaxed : []).filter((item, index, all) => RELAXED.has(item) && all.indexOf(item) === index),
      topGroupIds: (Array.isArray(body.topGroupIds) ? body.topGroupIds : [])
        .slice(0, TOP_GROUPS).filter(id => typeof id === 'string' && TARGET_ID.test(id)),
    }
  }
  if (body.event === 'opened' || body.event === 'added') {
    // 点「看整卷」没有具体题组，记卷号；名次是这份卷在结果里排第几行。
    const key = body.event === 'opened' && body.paperId != null ? 'paperId' : 'groupId'
    if (typeof body[key] !== 'string' || !TARGET_ID.test(body[key])) fail(`${key} 格式不对`)
    // sibling：没命中、但和命中的篇章同卷；它没有自己的名次，rank 是这份卷的名次。
    return { ...base, [key]: body[key], rank: count('rank', 1), ...(key === 'groupId' && body.sibling === true ? { sibling: true } : {}) }
  }
  return fail('event 不支持')
}

export function createSearchQueryLog({ dir, retentionDays = 180, now, warn }) {
  const log = createDailyJsonLog({ dir, prefix: 'search-queries', retentionDays, mode: 0o600, now, warn })
  return { dir, startRetention: log.startRetention, append: (entry, { accountType }) => log.append(() => ({ accountType, ...entry })) }
}

async function handleSearchLog({ request, response, context }) {
  const session = context.session || null
  // 登录才能写；本机免登录模式（authMode 'open'）照常收，记成 agent。
  if (!session && context.authMode === 'enforced') {
    context.sendJson(response, 401, { error: 'not_authenticated' })
    return
  }
  // 账号只在内存里用来限速，不写进日志。
  if (context.searchQueryLogRateLimiter && !context.searchQueryLogRateLimiter(session ? `user:${session.userId}` : 'anonymous')) {
    context.sendJson(response, 429, { error: '报得太频繁了。' })
    return
  }
  let entry
  try {
    entry = parseSearchLogEntry(await context.readJsonBody(request, { maxBytes: BODY_MAX_BYTES }))
  } catch (error) {
    context.sendJson(response, error.status || 400, { error: error.message })
    return
  }
  void context.searchQueryLog?.append(entry, { accountType: searchLogAccountType(session) })
  context.sendJson(response, 202, { ok: true })
}

export function createSearchQueryLogRoutes() {
  return [defineRoute('POST', /^\/api\/search\/log$/, handleSearchLog)]
}
