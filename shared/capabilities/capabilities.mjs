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

/** 每项能力最多挂一个额度；capability → limitKey。 */
export const LIMIT_OF_CAPABILITY = Object.freeze(Object.fromEntries(
  Object.entries(LIMITS).map(([limitKey, definition]) => [definition.capability, limitKey]),
))

/**
 * 包调整的唯一语义（ADR-0030 第 1 条「包调整」）。服务器每次请求算能力、管理台算矩阵都只用这一个函数。
 *
 * adjustments = { [packKey]: { [capability]: { has: boolean, limit: number|null } } }
 *   按格子存：某个包的某项能力被 Owner 改成 有（带额度，null = 不限）或 无；没写的格子跟随上游。
 *
 * 先把每个包按 includes 展开（继承来的能力并进来，额度取最宽），再把这个包自己的调整盖在展开结果上，
 * 所以「无」能关掉继承来的能力；下游包再从改过的结果继承。输出是平的包（includes: []），
 * 直接交给 computeAccountAccess({ packs })。没有任何调整时，算出来的能力和额度与按 includes 现算的默认包
 * 逐组合相同（verify-capability-table 守着）。底线能力去不掉，不认识的包、能力、内部包的调整忽略。
 */
export function flattenPacks(adjustments = {}) {
  const flat = {}
  const visit = (key, trail = new Set()) => {
    if (flat[key]) return flat[key]
    if (trail.has(key)) throw new Error(`能力包 includes 成环：${key}`)
    trail.add(key)
    const pack = CAPABILITY_PACKS[key]
    const capabilities = new Set()
    const limits = {}
    // 继承：先并入 includes 展开后的结果；额度取给了这项能力的包里最宽的（null = 不限）。
    const inherited = pack.includes.map(included => visit(included, trail))
    for (const parent of inherited) for (const capability of parent.capabilities) capabilities.add(capability)
    for (const [limitKey, definition] of Object.entries(LIMITS)) {
      let value
      for (const parent of inherited) {
        if (!parent.capabilities.has(definition.capability)) continue
        const parentValue = Object.hasOwn(parent.limits, limitKey) ? parent.limits[limitKey] : null
        value = value === null || parentValue === null ? null : Math.max(value ?? 0, parentValue)
      }
      if (value !== undefined) limits[limitKey] = value
    }
    // 包自己列的能力：额度写在包里就用包里的数，没写 = 不限；继承来的更宽时以宽的为准。
    for (const capability of pack.capabilities) {
      capabilities.add(capability)
      const limitKey = LIMIT_OF_CAPABILITY[capability]
      if (!limitKey) continue
      const own = Object.hasOwn(pack.limits, limitKey) ? pack.limits[limitKey] : null
      const parentValue = Object.hasOwn(limits, limitKey) ? limits[limitKey] : undefined
      limits[limitKey] = parentValue === undefined ? own : (parentValue === null || own === null ? null : Math.max(parentValue, own))
    }
    // Owner 的调整盖在最上面：有 = 加上并用给定额度；无 = 去掉（连继承来的一起）。内部包不接受调整。
    const own = key === 'internal' || !adjustments || !Object.hasOwn(adjustments, key) ? {} : adjustments[key]
    for (const [capability, value] of Object.entries(own || {})) {
      if (LOCKED_CAPABILITY_KEYS.includes(capability) || !isCapabilityKey(capability) || !value) continue
      const limitKey = LIMIT_OF_CAPABILITY[capability]
      if (value.has) {
        capabilities.add(capability)
        if (limitKey) {
          const limit = value.limit
          limits[limitKey] = Number.isSafeInteger(limit) && limit >= 0 ? limit : null
        }
      } else {
        capabilities.delete(capability)
        if (limitKey) delete limits[limitKey]
      }
    }
    flat[key] = { includes: [], capabilities, limits }
    return flat[key]
  }
  for (const key of Object.keys(CAPABILITY_PACKS)) visit(key)
  return flat
}

let defaultFlatPacks = null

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
  // 时间坏掉的行一律往收紧的方向算：给能力的行（pack/capability）不生效，deny 照常生效；
  // withdraw 见下。只有直接改库才会出现坏时间。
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
 * - packs：flattenPacks(调整) 的结果；服务器从用户库读调整后算好传进来，不传 = 没有调整的默认包。
 *   带 includes 的包形状也接受（按 includes 展开），只供测试对照默认语义用。
 * - 额度：每个额度取所有「给了这项能力的包」里最宽的值，任一包不限即不限。
 *   单项授权给的能力不带额度数字，按不限算。
 */
export function computeAccountAccess({
  role = 'member',
  accountKind = 'human',
  accountType,
  grants = [],
  now = Date.now(),
  packs = null,
} = {}) {
  const type = normalizeAccountType(accountType)
  if (accountKind === 'import_agent') return { accountType: type, capabilities: [], limits: {} }
  if (role === 'owner') return allAccess(type)

  const packSet = packs || (defaultFlatPacks ||= flattenPacks({}))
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
