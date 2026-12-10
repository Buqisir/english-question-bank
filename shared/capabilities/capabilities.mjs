// 账号能力表（ADR-0030）：能力 → 能力包 → 账号。前后端共用这一份。
//
// 三条不能破的约定：
// 1. 能力的键一旦上线就不改名。改名等于换一项能力，旧的授权记录会失效。
//    要废弃就留着键、从所有包里拿掉。
// 2. 运营权限（审卷、发布、题库写入、Agent 口令）不在这里，继续只认 users.role = 'owner'。
// 3. 账号的最终能力每次现算（computeAccountAccess），不落库、不缓存进会话。
//
// 额度（limits）在这一层只是数字位：这次只算出来、经 /api/auth/me 带给前端，
// 还没有任何入口按它拦截（拦截点由各入口以后接）。null 表示不限。

/** @typedef {{ label: string, description: string, implies?: string[], locked?: boolean }} CapabilityDefinition */
// locked: 底线能力（Owner 2026-12-10：答案、数据不丢、纠错不收费）。除导题 Agent 账号外总是给，
// 收回记录和管理台的包调整都去不掉它。

export const CAPABILITIES = Object.freeze({
  'bank.read': { label: '找题、看卷、题组详情', description: '产品的地基', locked: true },
  'bank.answers': { label: '看答案', description: '底线，不收费', locked: true },
  'bank.analysis': { label: '详细解析、讲评栏', description: '免费学生每天有题组数上限' },
  'dictionary.read': { label: '点词查词、獭獭词典词条', description: '' },
  'dictionary.insights': { label: '词频看板、本卷词汇表、熟词生义、单元学习', description: '' },
  'recommend.use': { label: '相似篇章、今日听力等推荐', description: '' },
  'listening.practice': { label: '听力做题、对答案、看原文', description: '' },
  'listening.precision': { label: '精听：逐句播放、连读标记、伴听连播', description: '' },
  'listening.download': { label: '下载录音离线听', description: '功能未做' },
  'notebook.use': { label: '题本收题、错题、纸上做完回来标错', description: '满了只停新增' },
  'vocab.notebook': { label: '生词本', description: '满了只停新增' },
  'vocab.review': { label: '复习卡', description: '随生词本容量' },
  'space.use': { label: '个人空间、换设备不丢', description: '底线，不收费', locked: true },
  'progress.detail': { label: '我的进展按题型看强弱', description: '没有时只看总数' },
  'analysis.personal': { label: '个人解析（本人副本）', description: '功能未上线' },
  'draft.compose': { label: '给自己组草稿卷、题本做成草稿卷', description: '免费学生有同时保存份数上限' },
  'export.pdf': { label: '服务器出 PDF：四款卷面、保存到个人空间', description: '超出额度可用浏览器打印' },
  'sheet.print': { label: '练习用答题卡 PDF', description: '算在 PDF 额度里' },
  'copybook.create': { label: '做一份字帖', description: '算在 PDF 额度里' },
  'copybook.batch': { label: '字帖每人一张、一周练字册', description: '老师订阅候选' },
  'roster.manage': { label: '学生名册', description: '' },
  'dictation.assign': { label: '过生词听写任务和它的分享码', description: '目前只内部用' },
  'lecture.project': { label: '讲评投屏', description: '' },
  'toolbox.use': { label: '老师工具箱', description: '老师订阅候选' },
  'class.manage': { label: '建班、布置任务、看全班汇总', description: '功能未做，老师订阅候选' },
  'class.join': { label: '加入班级、接收老师布置的任务', description: '功能未做' },
  'share.open': { label: '打开别人的分享链接、拿去用', description: '' },
  'share.link': { label: '用链接把题本、题集、字帖发给别人', description: '' },
  'share.listed': {
    label: '作品进「大家的题集」、拥有作者页',
    description: '以后还要求老师身份已确认',
    implies: ['share.link'],
  },
  'community.rate': { label: '评价卷子', description: '' },
  'community.report': { label: '纠错报告', description: '底线，不收费', locked: true },
  'community.request': { label: '求卷投票', description: '' },
})

export const CAPABILITY_KEYS = Object.freeze(Object.keys(CAPABILITIES))
export const LOCKED_CAPABILITY_KEYS = Object.freeze(CAPABILITY_KEYS.filter(key => CAPABILITIES[key].locked === true))

// 额度：每个额度挂在一项能力上，只有拥有这项能力的包才会给出它的数字。
export const LIMITS = Object.freeze({
  'bank.analysis.daily': { capability: 'bank.analysis', label: '详细解析每天题组数', per: 'day' },
  'notebook.items': { capability: 'notebook.use', label: '题本题数', per: null },
  'vocab.words': { capability: 'vocab.notebook', label: '生词本词数', per: null },
  'draft.saved': { capability: 'draft.compose', label: '同时保存的草稿卷份数', per: null },
  'export.pdf.daily': {
    capability: 'export.pdf',
    label: '服务器出 PDF 每天份数（答题卡、字帖也算在内）',
    per: 'day',
  },
})

export const LIMIT_KEYS = Object.freeze(Object.keys(LIMITS))

const FREE_STUDENT_CAPABILITIES = [
  'bank.read', 'bank.answers', 'bank.analysis',
  'dictionary.read',
  'listening.practice',
  'notebook.use', 'vocab.notebook', 'vocab.review',
  'space.use',
  'draft.compose', 'export.pdf', 'sheet.print',
  'class.join', 'share.open',
  'community.rate', 'community.report', 'community.request',
]

// 能力包。includes 的包整包并入（各自带自己的额度）；limits 里没写的额度 = 不限。
// 数字都是 Owner 2026-12-10 认可砍法时的暂定值。
export const CAPABILITY_PACKS = Object.freeze({
  free_student: {
    label: '免费学生',
    includes: [],
    capabilities: FREE_STUDENT_CAPABILITIES,
    limits: {
      'bank.analysis.daily': 3,
      'notebook.items': 100,
      'vocab.words': 200,
      'draft.saved': 3,
      'export.pdf.daily': 1,
    },
  },
  student_plus: {
    label: '学生订阅',
    includes: ['free_student'],
    capabilities: [
      'bank.analysis', 'notebook.use', 'vocab.notebook', 'draft.compose',
      'dictionary.insights', 'recommend.use',
      'listening.precision', 'listening.download',
      'progress.detail', 'analysis.personal',
      'export.pdf', 'copybook.create',
    ],
    limits: { 'export.pdf.daily': 30 },
  },
  teacher: {
    label: '老师',
    includes: ['student_plus'],
    capabilities: [
      'export.pdf',
      'copybook.batch', 'roster.manage', 'dictation.assign', 'lecture.project',
      'toolbox.use', 'class.manage', 'share.link', 'share.listed',
    ],
    limits: { 'export.pdf.daily': 100 },
  },
  // 公测期先空着：要收费时把选中的能力从 teacher 挪过来。
  teacher_plus: {
    label: '老师订阅',
    includes: [],
    capabilities: [],
    limits: {},
  },
  // 内部包：全部能力、不限额。只经授权记录发给内部账号，不对应账号类型。
  internal: {
    label: '内部',
    includes: [],
    capabilities: CAPABILITY_KEYS,
    limits: {},
  },
})

export const PACK_KEYS = Object.freeze(Object.keys(CAPABILITY_PACKS))

// 账号类型 = 用哪个包起步。users.account_type 只存这里的键（没有 CHECK 约束，
// 不认识的值按 FALLBACK_ACCOUNT_TYPE 处理）。
export const ACCOUNT_TYPES = Object.freeze({
  student: { label: '学生', pack: 'free_student' },
  teacher: { label: '老师', pack: 'teacher' },
})

export const ACCOUNT_TYPE_KEYS = Object.freeze(Object.keys(ACCOUNT_TYPES))
export const FALLBACK_ACCOUNT_TYPE = 'student'

// account_grants.kind 的取值（同样不用 CHECK，在代码里校验）。
export const GRANT_KINDS = Object.freeze({
  pack: '给一个能力包',
  capability: '给单项能力',
  deny: '收回单项能力',
  withdraw: '撤销之前的某条记录',
  account_type: '改账号类型（只留痕，不参与计算）',
})

export const GRANT_SOURCES = Object.freeze({
  manual: '手工',
  trial: '试用',
  gift: '赠送',
  subscription: '订阅',
  school: '学校统一开通',
  public_good: '公益',
  code: '兑换码',
})

export function isCapabilityKey(value) {
  return typeof value === 'string' && Object.hasOwn(CAPABILITIES, value)
}

export function isPackKey(value) {
  return typeof value === 'string' && Object.hasOwn(CAPABILITY_PACKS, value)
}

export function isAccountTypeKey(value) {
  return typeof value === 'string' && Object.hasOwn(ACCOUNT_TYPES, value)
}

export function normalizeAccountType(value) {
  return isAccountTypeKey(value) ? value : FALLBACK_ACCOUNT_TYPE
}

// 管理台以后会让 Owner 在默认包上做调整（加能力、减能力、改额度）。这里只定形状。
// 语义：remove 只改这个包「自己列出」的能力。被 includes 的包照样带进它们的能力和额度，
// 所以从 teacher 里 remove export.pdf 不会让老师失去它（student_plus 里也有），额度会落回
// 被包含包里的数字。要让某类账号整个失去一项能力，要么从每个相关包里都去掉，要么发 deny 授权。
// packOverrides = { [packKey]: { add?: string[], remove?: string[], limits?: { [limitKey]: number|null } } }
// 读取和存储由管理台那条线负责；本函数只负责把它盖在默认值上。不认识的键忽略。
export function resolvePacks(packOverrides = null) {
  const resolved = {}
  for (const [key, pack] of Object.entries(CAPABILITY_PACKS)) {
    const override = packOverrides && Object.hasOwn(packOverrides, key) ? packOverrides[key] : null
    const capabilities = new Set(pack.capabilities)
    const limits = { ...pack.limits }
    if (override) {
      for (const capability of override.add || []) if (isCapabilityKey(capability)) capabilities.add(capability)
      for (const capability of override.remove || []) {
        if (!LOCKED_CAPABILITY_KEYS.includes(capability)) capabilities.delete(capability)
      }
      for (const [limitKey, value] of Object.entries(override.limits || {})) {
        if (!Object.hasOwn(LIMITS, limitKey)) continue
        if (value === null) limits[limitKey] = null
        else if (Number.isSafeInteger(value) && value >= 0) limits[limitKey] = value
      }
    }
    resolved[key] = { includes: pack.includes, capabilities, limits }
  }
  return resolved
}

function expandPack(packs, key, out, seen = new Set()) {
  if (seen.has(key) || !Object.hasOwn(packs, key)) return
  seen.add(key)
  out.push(packs[key])
  for (const included of packs[key].includes) expandPack(packs, included, out, seen)
}

function closeOverImplies(capabilities) {
  const queue = [...capabilities]
  while (queue.length) {
    const key = queue.pop()
    for (const implied of CAPABILITIES[key]?.implies || []) {
      if (!capabilities.has(implied)) {
        capabilities.add(implied)
        queue.push(implied)
      }
    }
  }
  return capabilities
}

function impliesAny(key, denied) {
  const stack = [key]
  const seen = new Set()
  while (stack.length) {
    const current = stack.pop()
    if (seen.has(current)) continue
    seen.add(current)
    if (denied.has(current)) return true
    stack.push(...(CAPABILITIES[current]?.implies || []))
  }
  return false
}

function timeMs(value) {
  if (value === null || value === undefined || value === '') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : NaN
}

// 只返回 now 时刻生效的授权行（不含被 withdraw 的、未开始的、已到期的、记录类的）。
export function activeGrants(grants, now = Date.now()) {
  const nowMs = typeof now === 'number' ? now : Date.parse(now)
  const rows = Array.isArray(grants) ? grants : []
  // 时间坏掉的行一律往收紧的方向算：给能力的行（pack/capability）不生效，
  // 收回类的行（deny/withdraw）照常生效。只有直接改库才会出现坏时间。
  // 一条坏时间的 withdraw 只撤给能力的行，不撤 deny（撤 deny 等于放行）。
  const kindById = new Map(rows.filter(Boolean).map(row => [row.id, row.kind]))
  const withdrawn = new Set()
  for (const row of rows) {
    if (row?.kind !== 'withdraw') continue
    const startsMs = timeMs(row.starts_at ?? row.startsAt)
    if (startsMs === null || startsMs <= nowMs) withdrawn.add(row.target)
    else if (Number.isNaN(startsMs) && kindById.get(row.target) !== 'deny') withdrawn.add(row.target)
  }
  return rows.filter(row => {
    if (!row || !['pack', 'capability', 'deny'].includes(row.kind)) return false
    if (withdrawn.has(row.id)) return false
    const startsMs = timeMs(row.starts_at ?? row.startsAt)
    const endsMs = timeMs(row.ends_at ?? row.endsAt)
    if (Number.isNaN(startsMs) || Number.isNaN(endsMs)) return row.kind === 'deny'
    if (startsMs !== null && startsMs > nowMs) return false
    if (endsMs !== null && endsMs <= nowMs) return false
    return true
  })
}

function allAccess(accountType) {
  return {
    accountType,
    capabilities: [...CAPABILITY_KEYS].sort(),
    limits: Object.fromEntries(LIMIT_KEYS.map(key => [key, null])),
  }
}

/**
 * 账号的最终能力 = 账号类型的包 ∪ 当前有效授权给的包和能力 − 当前有效的收回项。
 * 纯函数：同样的输入永远给同样的输出，不读库、不读时钟以外的状态。
 *
 * - role 'owner'（真人）：全部能力、不限额（和今天 Owner 什么都能用一致）。
 * - accountKind 'import_agent'：一项都没有。
 * - 底线能力（locked）总是给。
 * - packs：已经盖好调整的包（resolvePacks 的输出形状）。管理台那条线在外面算好传进来；
 *   不传就用 packOverrides 现盖，再不传就是文件里的默认包。
 * - 额度：每个额度取所有「给了这项能力的包」里最宽的值，任一包不限即不限。
 *   单项授权给的能力不带额度数字，按不限算。
 */
export function computeAccountAccess({
  role = 'member',
  accountKind = 'human',
  accountType,
  grants = [],
  now = Date.now(),
  packOverrides = null,
  packs = null,
} = {}) {
  const type = normalizeAccountType(accountType)
  if (accountKind === 'import_agent') return { accountType: type, capabilities: [], limits: {} }
  if (role === 'owner') return allAccess(type)

  const packSet = packs || resolvePacks(packOverrides)
  const contributors = []
  expandPack(packSet, ACCOUNT_TYPES[type].pack, contributors)
  const singles = new Set()
  const denied = new Set()
  for (const grant of activeGrants(grants, now)) {
    if (grant.kind === 'pack') expandPack(packSet, grant.target, contributors)
    else if (grant.kind === 'capability' && isCapabilityKey(grant.target)) singles.add(grant.target)
    else if (grant.kind === 'deny' && isCapabilityKey(grant.target)) denied.add(grant.target)
  }

  const capabilities = new Set(singles)
  for (const pack of contributors) for (const key of pack.capabilities) capabilities.add(key)
  closeOverImplies(capabilities)
  for (const key of [...capabilities]) if (impliesAny(key, denied)) capabilities.delete(key)
  for (const key of LOCKED_CAPABILITY_KEYS) capabilities.add(key)

  const limits = {}
  for (const [limitKey, definition] of Object.entries(LIMITS)) {
    if (!capabilities.has(definition.capability)) continue
    let value = singles.has(definition.capability) ? null : undefined
    for (const pack of contributors) {
      if (value === null) break
      if (!pack.capabilities.has(definition.capability)) continue
      const packValue = Object.hasOwn(pack.limits, limitKey) ? pack.limits[limitKey] : null
      value = packValue === null ? null : Math.max(value ?? 0, packValue)
    }
    // 能力只经 implies 得到（没有包直接给）时按不限算。
    limits[limitKey] = value === undefined ? null : value
  }

  return { accountType: type, capabilities: [...capabilities].sort(), limits }
}
