// 换设备不丢（个人空间 N5）接口：
//   GET /api/learner-resume?kind=recent-group                       最近打开的题组（≤ 12 条）
//   GET /api/learner-resume?kind=listening-answer&scope=notebook:<id> 一本题本里的作答状态
//   PUT /api/learner-resume  { items: [{ kind, scope, key, value, touchedAt }] }  批量写（≤ 50 条），返回每条留下的那份
// 只给登录的真人账号用；学习者现在只能是本人（context.resolveDataUserId）。
import { defineRoute } from '../router/index.mjs'
import { assertJsonContentType, assertSameOrigin } from '../paper-translation/csrf.mjs'
import {
  ANSWER_KEY_PATTERN, GROUP_ID_PATTERN, LEARNER_RESUME_KINDS, MAX_BATCH_ITEMS, MAX_VALUE_BYTES,
  NOTEBOOK_SCOPE_PATTERN, OPTION_ID_PATTERN,
} from '../../shared/learner-resume/merge.mjs'
import { readLearnerResume, writeLearnerResume } from './learnerResume.mjs'

function requestError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

const invalid = message => requestError(400, 'LEARNER_RESUME_REQUEST_INVALID', message)

function signedIn(context) {
  return context.session?.accountKind === 'human' && ['owner', 'member'].includes(context.session.role)
}

const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const TOUCHED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

function scopeValid(kind, scope) {
  return kind === 'recent-group' ? scope === '' : typeof scope === 'string' && NOTEBOOK_SCOPE_PATTERN.test(scope)
}

/** 只留白名单里的字段，别的（题干、原文）一律不收。 */
function cleanValue(kind, value) {
  if (!isPlainObject(value)) return null
  if (kind === 'recent-group') return Object.keys(value).length === 0 ? {} : null
  const { choice, ...rest } = value
  if (Object.keys(rest).length) return null
  if (!(choice === null || (typeof choice === 'string' && OPTION_ID_PATTERN.test(choice)))) return null
  return { choice }
}

export function parseResumeItems(input) {
  if (!Array.isArray(input?.items) || input.items.length === 0 || input.items.length > MAX_BATCH_ITEMS) {
    throw invalid(`一次记 1 到 ${MAX_BATCH_ITEMS} 条。`)
  }
  return input.items.map(item => {
    const { kind, scope = '', key, value, touchedAt } = isPlainObject(item) ? item : {}
    if (!LEARNER_RESUME_KINDS.includes(kind)) throw invalid('不认识的记录类型。')
    const keyValid = kind === 'recent-group' ? GROUP_ID_PATTERN.test(key ?? '') : ANSWER_KEY_PATTERN.test(key ?? '')
    if (typeof key !== 'string' || !keyValid || !scopeValid(kind, scope)) throw invalid('记录缺少有效的题组、题本或题目。')
    if (typeof touchedAt !== 'string' || !TOUCHED_AT.test(touchedAt)) throw invalid('记录缺少有效的时间。')
    const clean = cleanValue(kind, value)
    if (!clean || Buffer.byteLength(JSON.stringify(clean)) > MAX_VALUE_BYTES) throw invalid('记录内容不符合要求。')
    return { kind, scope, key, value: clean, touchedAt }
  })
}

function withUserDb(context, readOnly, action) {
  const db = context.openUserDatabase({ readOnly })
  try { return action(db, context.resolveDataUserId(context)) } finally { db.close() }
}

function readItems(context, url) {
  const kind = url.searchParams.get('kind')
  const scope = url.searchParams.get('scope')
  if (!LEARNER_RESUME_KINDS.includes(kind)) throw invalid('不认识的记录类型。')
  const effectiveScope = scope ?? ''
  if (!scopeValid(kind, effectiveScope)) throw invalid('题本编号不对。')
  return { kind, scope: effectiveScope,
    items: withUserDb(context, true, (db, learnerId) => readLearnerResume(db, learnerId, kind, effectiveScope)) }
}

function writeItems(context, input) {
  const items = parseResumeItems(input)
  return { items: withUserDb(context, false, (db, learnerId) => writeLearnerResume(db, learnerId, items)) }
}

export function createLearnerResumeRoutes() {
  return [
    defineRoute('GET', /^\/api\/learner-resume$/, handler('GET', ({ context, url }) => readItems(context, url))),
    defineRoute('PUT', /^\/api\/learner-resume$/, handler('PUT', ({ context, input }) => writeItems(context, input))),
  ]
}

function handler(method, handle) {
  return async ({ request, response, context, url }) => {
    response.setHeader('cache-control', 'private, no-store')
    if (!signedIn(context)) {
      context.sendJson(response, 401, { error: 'not_authenticated' })
      return
    }
    try {
      let input
      if (method !== 'GET') {
        assertSameOrigin(request, { publicOrigin: context.paperTranslation?.config?.publicOrigin })
        assertJsonContentType(request)
        try { input = await context.readJsonBody(request, { maxBytes: 80_000 }) }
        catch (error) {
          if (error.message !== 'Invalid JSON body') throw error
          throw invalid('请求正文不是有效的 JSON。')
        }
      }
      context.sendJson(response, 200, handle({ context, input, url }))
    } catch (error) {
      if (response.destroyed) return
      if (error.code === 'TRANSLATION_CSRF') {
        context.sendJson(response, 403, { error: '请求须来自题库页面。', code: 'same_origin_required' })
        return
      }
      if (!error.status) throw error
      context.sendJson(response, error.status, { error: error.message, code: error.code })
    }
  }
}
