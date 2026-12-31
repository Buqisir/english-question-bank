// 管理台「能力表」页的接口（Owner 专用，/api/admin/capability-table*）。
// 形状由 server/capabilities/capabilityTableRoutes.mjs 出；能力键、包名来自 shared/capabilities/capabilities.mjs。
import { apiErrorFromResponse, apiFetchKeepingNetworkErrors } from '../../services/httpClient'

export type CapabilityCellValue = { has: boolean; limit: number | null }

export type CapabilityCell = CapabilityCellValue & {
  /** own：包自己给的；included：经 includes 从别的包带来（via 是那个包）；locked：底线能力；none：没有。 */
  source: 'own' | 'included' | 'locked' | 'none'
  via?: string
  default: CapabilityCellValue
  /** Owner 改过，和仓库里的默认值不同。 */
  adjusted: boolean
}

export type CapabilityRow = {
  key: string
  label: string
  description: string
  group: string
  locked: boolean
  implies: string[]
  /** 这项能力带额度时：label 是字段名（「每天最多几个题组」），per 是「每天」「最多」，unit 是单位（「题组」）。 */
  limit: { key: string; label: string; per: string; unit: string } | null
}

export type CapabilityPack = {
  key: string
  /** 包名，例如「学生订阅包」：只在浮层的来源说明和查账号里出现。 */
  label: string
  /** 列头用 Owner 的说法：免费学生、收费学生、老师（公测免费）、收费老师、内部。 */
  columnLabel: string
  includes: string[]
  /** 内部包：整列不能改。 */
  editable: boolean
  /** account_type 落在这一档的账号数（授权带来的不算）。 */
  accountCount: number | null
  affects: string[]
}

export type CapabilityLogEntry = {
  id: string
  pack: string
  capability: string
  before: CapabilityCellValue
  after: CapabilityCellValue
  /** null：单格改动；'reset-all'：一键全部恢复默认那一次。 */
  action: 'set' | 'reset' | 'reset-all' | 'revert'
  actor: string
  createdAt: string
}

export type CapabilityTableState = {
  capabilities: CapabilityRow[]
  packs: CapabilityPack[]
  cells: Record<string, Record<string, CapabilityCell>>
  log: CapabilityLogEntry[]
  preview: { pack: string; label: string } | null
}

export type AccountLookup = {
  user: { username: string; role: 'owner' | 'member'; accountKind: string; accountType: string | null; accountTypeLabel: string; status: string }
  grants: Array<{
    id: string; kind: string; target: string; targetLabel: string; startsAt: string | null; endsAt: string | null
    source: string; note: string | null; createdAt: string; active: boolean; inactiveReason: string | null
  }>
  capabilities: Array<{
    key: string; label: string; group: string; has: boolean; limit: number | null
    limitLabel: string | null
    /** 每一项从哪来，按顺序：「免费学生包」「授权：学生订阅包（到 2027-06-30）」「底线能力」「Owner 角色」等。 */
    sources: string[]
    /** 被收回时写是哪条授权。 */
    deniedBy: string | null
  }>
}

const base = '/api/admin/capability-table'

async function send<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetchKeepingNetworkErrors(base + path, init)
  if (!response.ok) throw await apiErrorFromResponse(response)
  return response.json() as Promise<T>
}

const post = (body: object): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const capabilityTableApi = {
  load: (signal?: AbortSignal) => send<CapabilityTableState>('', { signal }),
  setCell: (pack: string, capability: string, value: CapabilityCellValue) =>
    send<CapabilityTableState>('/cell', post({ pack, capability, ...value })),
  resetCell: (pack: string, capability: string) => send<CapabilityTableState>('/cell', post({ pack, capability, reset: true })),
  resetAll: () => send<CapabilityTableState>('/reset-all', post({})),
  revert: (logId: string) => send<CapabilityTableState>(`/log/${encodeURIComponent(logId)}/revert`, post({})),
  lookup: (username: string, signal?: AbortSignal) =>
    send<AccountLookup>(`/accounts?username=${encodeURIComponent(username)}`, { signal }),
  setPreview: (pack: string | null) => send<{ preview: CapabilityTableState['preview'] }>('/preview', post({ pack })),
}

/** 格子里显示的字：有 / 无 / 额度数字带单位。 */
export function cellText(cell: CapabilityCellValue, limit: CapabilityRow['limit']) {
  if (!cell.has) return '无'
  if (!limit || cell.limit === null) return limit ? '不限' : '有'
  return `${limit.per} ${cell.limit} ${limit.unit}`
}
