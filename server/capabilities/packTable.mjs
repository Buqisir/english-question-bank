// 管理台「能力表」的纯计算（docs/cuts/capability-table/spec.md，ADR-0030 之上）。
//
// 能力、默认包和「包调整」的语义（flattenPacks：按 includes 展开后盖 Owner 的格子调整）都在
// shared/capabilities/capabilities.mjs，服务器每次请求和这里的矩阵用同一个函数。
// 这里只做管理台要的东西：数据库行 → 调整、档位（列）、格子、改一格的校验、查账号的来源说明。
import {
  ACCOUNT_TYPES,
  CAPABILITIES,
  CAPABILITY_KEYS,
  CAPABILITY_PACKS,
  GRANT_SOURCES,
  LIMITS,
  LIMIT_OF_CAPABILITY,
  LOCKED_CAPABILITY_KEYS,
  activeGrants,
  computeAccountAccess,
  flattenPacks,
  isCapabilityKey,
  isPackKey,
  normalizeAccountType,
} from '../../shared/capabilities/capabilities.mjs'

// 展开与盖调整的语义只在 shared/capabilities/ 一处（flattenPacks），这里转出去给管理台和测试用。
export { LIMIT_OF_CAPABILITY, flattenPacks }

// 矩阵的列 = Owner 说的「档」：一档 = 一个账号类型 + 一组授权包，正好是一个真实账号会有的组合。
// 「收费老师」= 老师账号 + 老师订阅包授权，所以这一列里老师档给的也算。
// key 同时是 Owner 在这一列改动时写进的包。
export const TIERS = Object.freeze([
  { key: 'free_student', label: '免费学生', accountType: 'student', grantPacks: [], editable: true },
  { key: 'student_plus', label: '收费学生', accountType: 'student', grantPacks: ['student_plus'], editable: true },
  { key: 'teacher', label: '老师（公测免费）', accountType: 'teacher', grantPacks: [], editable: true },
  { key: 'teacher_plus', label: '收费老师', accountType: 'teacher', grantPacks: ['teacher_plus'], editable: true },
  // 内部包全给、不限额，不让改。
  { key: 'internal', label: '内部', accountType: 'student', grantPacks: ['internal'], editable: false },
])

export function findTier(key) {
  return TIERS.find(tier => tier.key === key) || null
}

const PACK_LABELS = Object.freeze({
  free_student: '免费学生包',
  student_plus: '学生订阅包',
  teacher: '老师包',
  teacher_plus: '老师订阅包',
  internal: '内部包',
})

export function packLabel(key) {
  return PACK_LABELS[key] || CAPABILITY_PACKS[key]?.label || key
}

// 矩阵行的分组（按能力键的前缀）。新加的前缀没写进来时归「其他」。
const GROUP_OF_SCOPE = Object.freeze({
  bank: '找题与答案',
  dictionary: '词汇', recommend: '词汇', vocab: '词汇',
  listening: '听力',
  notebook: '题本与积累',
  space: '个人空间', progress: '个人空间', analysis: '个人空间',
  draft: '组卷与打印', export: '组卷与打印', sheet: '组卷与打印', copybook: '组卷与打印',
  roster: '老师工具', dictation: '老师工具', lecture: '老师工具', toolbox: '老师工具',
  class: '班级',
  share: '分享',
  community: '社区',
})

export function capabilityGroup(key) {
  return GROUP_OF_SCOPE[key.split('.')[0]] || '其他'
}

// 额度在界面上的说法：per day = 「每天 N 单位」，其余 = 「最多 N 单位」。
const LIMIT_WORDS = Object.freeze({
  'bank.analysis.daily': { unit: '题组', field: '每天最多几个题组' },
  'notebook.items': { unit: '题', field: '最多收几题' },
  'vocab.words': { unit: '词', field: '最多收几个词' },
  'draft.saved': { unit: '份', field: '同时最多保存几份', per: '同时' },
  'export.pdf.daily': { unit: '份', field: '每天最多几份' },
})

export function limitPresentation(limitKey) {
  const definition = LIMITS[limitKey]
  if (!definition) return null
  const words = LIMIT_WORDS[limitKey] || { unit: '', field: definition.label }
  return {
    key: limitKey,
    label: words.field,
    per: words.per || (definition.per === 'day' ? '每天' : '最多'),
    unit: words.unit,
  }
}

export const MAX_LIMIT_VALUE = 100000

/** 数据库行 → { [pack]: { [capability]: { has, limit } } }。不认识的包、能力、底线能力、内部包的行忽略。 */
export function adjustmentsFromRows(rows) {
  const out = {}
  for (const row of rows || []) {
    const pack = row.pack
    const capability = row.capability
    if (!isPackKey(pack) || pack === 'internal' || !isCapabilityKey(capability)) continue
    if (LOCKED_CAPABILITY_KEYS.includes(capability)) continue
    const has = row.has === 1 || row.has === true
    const rawLimit = row.limit_value ?? row.limit ?? null
    const limit = has && LIMIT_OF_CAPABILITY[capability] && Number.isSafeInteger(rawLimit) && rawLimit >= 0 ? rawLimit : null
    ;(out[pack] ||= {})[capability] = { has, limit }
  }
  return out
}

/** 一档的最终能力：就是一个真实账号（这一档的账号类型 + 授权包）算出来的结果。 */
export function tierAccess(tier, packs) {
  return computeAccountAccess({
    role: 'member',
    accountKind: 'human',
    accountType: tier.accountType,
    grants: tier.grantPacks.map(target => ({ id: `tier-${tier.key}-${target}`, kind: 'pack', target, starts_at: null, ends_at: null })),
    packs,
  })
}

function cellValue(access, capability) {
  const has = access.capabilities.includes(capability)
  const limitKey = LIMIT_OF_CAPABILITY[capability]
  return { has, limit: has && limitKey ? access.limits[limitKey] ?? null : null }
}

function packChain(key) {
  const chain = []
  const walk = current => {
    if (chain.includes(current) || !CAPABILITY_PACKS[current]) return
    chain.push(current)
    for (const included of CAPABILITY_PACKS[current].includes) walk(included)
  }
  walk(key)
  return chain
}

function tierPacks(tier) {
  return [...new Set([...packChain(ACCOUNT_TYPES[tier.accountType].pack), ...tier.grantPacks.flatMap(packChain)])]
}

/** 这一格的能力是这一档里哪个包「自己」给的（默认列表或 Owner 调整）。 */
function providerOf(tier, capability, adjustments) {
  // 先看这一列自己的包，再看它包含的（账号类型的包链、其余授权包）。
  for (const key of [tier.key, ...tierPacks(tier).filter(key => key !== tier.key)]) {
    const adjusted = adjustments[key]?.[capability]
    if (adjusted) { if (adjusted.has) return key; continue }
    if (CAPABILITY_PACKS[key].capabilities.includes(capability)) return key
  }
  return null
}

/**
 * 矩阵：{ [tier]: { [capability]: { has, limit, default, adjusted, source, via } } }。
 * has / limit 是这一档账号真实算出来的值（computeAccountAccess），default 是没有任何调整时的值。
 */
export function buildCells(adjustments = {}) {
  const packs = flattenPacks(adjustments)
  const defaults = flattenPacks({})
  const cells = {}
  for (const tier of TIERS) {
    const access = tierAccess(tier, packs)
    const defaultAccess = tierAccess(tier, defaults)
    cells[tier.key] = {}
    for (const capability of CAPABILITY_KEYS) {
      const value = cellValue(access, capability)
      let source = 'none'
      let via
      if (LOCKED_CAPABILITY_KEYS.includes(capability)) source = 'locked'
      else if (value.has) {
        const provider = providerOf(tier, capability, adjustments)
        if (provider === tier.key) source = 'own'
        else if (provider) { source = 'included'; via = provider }
        else source = 'implied'
      }
      cells[tier.key][capability] = {
        ...value,
        default: cellValue(defaultAccess, capability),
        adjusted: Boolean(adjustments[tier.key]?.[capability]),
        source,
        ...(via ? { via } : {}),
      }
    }
  }
  return cells
}

/**
 * 把一格改成 value 以后的调整表。返回 { adjustments } 或 { error, message }。
 * 规则：底线能力和内部包不能改；改完以后这一档算出来的值必须正好是 Owner 要的
 * （例如「收费老师」包含老师档，老师档给了的，在这一列关不掉，要去老师列关）。
 * 改回和默认一样时删掉这一格的调整行。
 */
export function applyCellChange(adjustments, tierKey, capability, value) {
  const tier = findTier(tierKey)
  if (!tier || !isCapabilityKey(capability)) return { error: 'unknown_cell', message: '没有这一格。' }
  if (!tier.editable) return { error: 'tier_locked', message: '内部档不能改。' }
  if (LOCKED_CAPABILITY_KEYS.includes(capability)) return { error: 'capability_locked', message: '底线能力不能关。' }
  const limitKey = LIMIT_OF_CAPABILITY[capability]
  const has = value?.has === true
  let limit = null
  if (has && limitKey && value.limit !== null && value.limit !== undefined) {
    if (!Number.isSafeInteger(value.limit) || value.limit < 0 || value.limit > MAX_LIMIT_VALUE) {
      return { error: 'invalid_limit', message: `额度要填 0 到 ${MAX_LIMIT_VALUE} 的整数。` }
    }
    limit = value.limit
  }
  const wanted = { has, limit }
  const next = structuredClone(adjustments)
  ;(next[tier.key] ||= {})[capability] = wanted
  // 和这个包不改时一样就不留调整行。
  const without = structuredClone(adjustments)
  if (without[tier.key]) delete without[tier.key][capability]
  const baseline = cellValue(tierAccess(tier, flattenPacks(without)), capability)
  const candidate = baseline.has === wanted.has && baseline.limit === wanted.limit ? without : next
  const result = cellValue(tierAccess(tier, flattenPacks(candidate)), capability)
  if (result.has !== wanted.has || result.limit !== wanted.limit) {
    const base = tier.grantPacks.length ? findTier(ACCOUNT_TYPES[tier.accountType].pack) : null
    const implier = CAPABILITY_KEYS.find(key => (CAPABILITIES[key].implies || []).includes(capability))
    const message = base && !wanted.has
      ? `这一档包含「${base.label}」，那一档已经给了这一项，要先在「${base.label}」列关掉。`
      : base && wanted.has
        ? `这一档包含「${base.label}」，那一档给的额度更宽，这一列不能比它少。`
        : implier && !wanted.has
          ? `这一档有「${CAPABILITIES[implier].label}」，它连带这一项，要先关掉它。`
          : '这样改算出来的结果和要的不一样，没有保存。'
    return { error: 'not_effective', message }
  }
  // 去掉空的包。
  for (const key of Object.keys(candidate)) if (Object.keys(candidate[key]).length === 0) delete candidate[key]
  return { adjustments: candidate, before: cellValue(tierAccess(tier, flattenPacks(adjustments)), capability), after: result }
}

export function cellOf(adjustments, tierKey, capability) {
  const tier = findTier(tierKey)
  return tier ? cellValue(tierAccess(tier, flattenPacks(adjustments)), capability) : null
}

/** 管理台的表头和行（给前端）。 */
export function describeTable() {
  return {
    capabilities: CAPABILITY_KEYS.map(key => ({
      key,
      label: CAPABILITIES[key].label,
      description: CAPABILITIES[key].description,
      group: capabilityGroup(key),
      locked: LOCKED_CAPABILITY_KEYS.includes(key),
      implies: (CAPABILITIES[key].implies || []).map(implied => CAPABILITIES[implied]?.label || implied),
      limit: LIMIT_OF_CAPABILITY[key] ? limitPresentation(LIMIT_OF_CAPABILITY[key]) : null,
    })),
    tiers: TIERS.map(tier => ({ key: tier.key, label: packLabel(tier.key), columnLabel: tier.label, includes: tierPacks(tier).filter(key => key !== tier.key), editable: tier.editable,
      // 改这一列会沿 includes 带动的其他档（下游从改过的结果继承）。
      affects: TIERS.filter(other => other.key !== tier.key && other.editable && tierPacks(other).includes(tier.key)).map(other => other.label) })),
  }
}

// ── 查账号：每项能力从哪来 ─────────────────────────────────────────────

const dateText = value => {
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return ''
  const date = new Date(ms)
  return `${date.getUTCFullYear()}/${date.getUTCMonth() + 1}/${date.getUTCDate()}`
}

export function grantLabel(grant) {
  const source = GRANT_SOURCES[grant.source] || grant.source
  const ends = grant.ends_at ?? grant.endsAt
  const tail = [source, ends ? `到 ${dateText(ends)}` : null].filter(Boolean).join('，')
  if (grant.kind === 'pack') return `授权：${packLabel(grant.target)}${tail ? `（${tail}）` : ''}`
  if (grant.kind === 'capability') return `授权：单项${tail ? `（${tail}）` : ''}`
  if (grant.kind === 'deny') return `收回${tail ? `（${tail}）` : ''}`
  return grant.kind
}

export function grantTargetLabel(grant) {
  if (grant.kind === 'pack') return packLabel(grant.target)
  if (grant.kind === 'capability') return `单项：${CAPABILITIES[grant.target]?.label || grant.target}`
  if (grant.kind === 'deny') return `收回：${CAPABILITIES[grant.target]?.label || grant.target}`
  if (grant.kind === 'withdraw') return '撤销一条记录'
  if (grant.kind === 'account_type') return `改账号类型为 ${ACCOUNT_TYPES[grant.target]?.label || grant.target}`
  return grant.target
}

/** 授权为什么没生效（给查账号页）。null = 生效中，或不是会生效的那类记录。 */
export function grantInactiveReason(grant, grants, now = Date.now()) {
  if (!['pack', 'capability', 'deny'].includes(grant.kind)) return '只留痕'
  if (activeGrants([grant, ...grants.filter(row => row.kind === 'withdraw')], now).some(row => row.id === grant.id)) return null
  const nowMs = typeof now === 'number' ? now : Date.parse(now)
  if (grants.some(row => row.kind === 'withdraw' && row.target === grant.id)) return '已撤销'
  if (grant.starts_at && Date.parse(grant.starts_at) > nowMs) return '未开始'
  if (grant.ends_at && Date.parse(grant.ends_at) <= nowMs) return '已到期'
  return '未生效'
}

/**
 * 说明一个账号每项能力的来源。规则照抄 computeAccountAccess（同一份 packs、同一组授权），
 * verify-capability-table 断言两者的能力集合和额度完全相同，防止漂移。
 */
export function explainAccountAccess({ role = 'member', accountKind = 'human', accountType, grants = [], now = Date.now(), packs }) {
  const type = normalizeAccountType(accountType)
  const access = computeAccountAccess({ role, accountKind, accountType: type, grants, now, packs })
  const items = {}
  for (const key of CAPABILITY_KEYS) items[key] = { has: access.capabilities.includes(key), sources: [], deniedBy: null, limitFrom: null }
  if (accountKind === 'import_agent') return { access, items }
  if (role === 'owner') {
    for (const key of CAPABILITY_KEYS) items[key].sources.push('Owner 角色（全部能力、不限额）')
    return { access, items }
  }
  const contributors = [{ label: `${packLabel(ACCOUNT_TYPES[type].pack)}（账号类型）`, pack: packs[ACCOUNT_TYPES[type].pack] }]
  const active = activeGrants(grants, now)
  for (const grant of active) {
    if (grant.kind === 'pack' && packs[grant.target]) contributors.push({ label: grantLabel(grant), pack: packs[grant.target] })
  }
  for (const key of CAPABILITY_KEYS) {
    const item = items[key]
    const limitKey = LIMIT_OF_CAPABILITY[key]
    for (const contributor of contributors) {
      if (!contributor.pack.capabilities.has(key)) continue
      item.sources.push(contributor.label)
    }
    for (const grant of active) {
      if (grant.kind === 'capability' && grant.target === key) item.sources.push(grantLabel(grant))
    }
    if (item.has && !item.sources.length) {
      const implier = CAPABILITY_KEYS.find(other => access.capabilities.includes(other) && (CAPABILITIES[other].implies || []).includes(key))
      if (implier) item.sources.push(`随「${CAPABILITIES[implier].label}」连带`)
    }
    if (LOCKED_CAPABILITY_KEYS.includes(key)) item.sources = ['底线能力']
    const deny = active.find(grant => grant.kind === 'deny' && (grant.target === key || impliesChain(key).includes(grant.target)))
    if (deny && !item.has) item.deniedBy = grantLabel(deny) + (deny.note ? `：${deny.note}` : '')
    // 额度：最宽的那个来源。
    if (item.has && limitKey) {
      const value = access.limits[limitKey] ?? null
      const single = active.find(grant => grant.kind === 'capability' && grant.target === key)
      if (single) item.limitFrom = grantLabel(single)
      else {
        const match = contributors.find(contributor => contributor.pack.capabilities.has(key)
          && (Object.hasOwn(contributor.pack.limits, limitKey) ? contributor.pack.limits[limitKey] : null) === value)
        item.limitFrom = match?.label || null
      }
      if (item.limitFrom) item.sources = [item.limitFrom, ...item.sources.filter(source => source !== item.limitFrom)]
    }
  }
  return { access, items }
}

function impliesChain(key) {
  const out = []
  const stack = [...(CAPABILITIES[key]?.implies || [])]
  while (stack.length) {
    const current = stack.pop()
    if (out.includes(current)) continue
    out.push(current)
    stack.push(...(CAPABILITIES[current]?.implies || []))
  }
  return out
}
