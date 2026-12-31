// 小海湾纪念物（人文关怀 K1）：页面用到的接口。服务器在 server/my-space/keepsakes.mjs + mySpaceRoutes.mjs，
// 规格 docs/cuts/cove-keepsakes/spec.md（八条底线）。
import { requestJson } from '../../services/httpClient.ts'
import type { FieldFind } from '../../shared-ui/cove/field/CoveField.tsx'
import type { FieldPlant } from '../../../../shared/keepsakes/coveField.mjs'
import { KEEPSAKE_TIME_ZONE_HEADER, type KeepsakeKind } from '../../../../shared/keepsakes/keepsakes.mjs'

/**
 * 「一天」按用户本地日算（同日同卷一枚扇贝、一天最多一只蛤、清单里的日期），由服务器按这个请求头算好。
 * 会发纪念物或要读日期的请求带上它；浏览器给不出时区就不带，服务器回退。
 */
export function timeZoneHeaders(): Record<string, string> {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return zone ? { [KEEPSAKE_TIME_ZONE_HEADER]: zone } : {}
  } catch {
    return {}
  }
}

export type KeepsakeDetail = { paperTitle?: string; label?: string; module?: string; word?: string }

export type Keepsake = {
  /** 稳定不变；画面用 coveSeed + id 算位置和花的品种。 */
  id: string
  kind: KeepsakeKind
  occurredAt: string
  /** 发生那天（用户本地日，YYYY-MM-DD）。 */
  day: string
  paperId: string | null
  groupId: string | null
  questionId: string | null
  detail: KeepsakeDetail
  /** 扇贝：报告的问题已改好并上线。 */
  followUp: { kind: 'fixed'; at: string; day: string | null } | null
  seen: boolean
}

/** 坡上的花和潮池里的物件，服务器按同一套规则算好（shared/keepsakes/coveField.mjs）。 */
type CoveFieldPayload = { plants: FieldPlant[]; pool: Array<{ kind: 'stone' | 'starfish' | 'scallop' | 'clam'; day: string }>; finds: FieldFind[] }

/** 整页清单。没有总数字段（记事不记分）。 */
export type KeepsakeList = CoveFieldPayload & { schemaVersion: 1; coveSeed: string; today: string; items: Keepsake[] }

/**
 * 个人空间首页那一条（overview.cove）：最近几件，够画就行。
 * freshIds 只用来进海湾时让新物件淡入一次；不得据此画红点、数字、角标或任何提示（八条底线：不催）。
 */
export type CoveOverview = CoveFieldPayload & {
  coveSeed: string
  today: string
  recent: Array<Pick<Keepsake, 'id' | 'kind' | 'occurredAt' | 'day'>>
  freshIds: string[]
}

export async function readKeepsakes(signal?: AbortSignal): Promise<KeepsakeList> {
  const list = await requestJson<KeepsakeList>('/api/my-space/keepsakes', { cache: 'no-store', signal, headers: timeZoneHeaders() })
  // 部署换版的一小会儿可能还是旧服务器答的，没有花田这几段：当作空坡，不让画面报错。
  return { ...list, plants: list.plants ?? [], pool: list.pool ?? [], finds: list.finds ?? [] }
}

export function markKeepsakesSeen(ids: string[]) {
  return requestJson<{ changed: number }>('/api/my-space/keepsakes/seen', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
  })
}
