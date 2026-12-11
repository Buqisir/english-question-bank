// 课件台的题库数据（BUB-474）：沿用整卷页已有的只读接口，不加服务端接口。
// - 卷子资产、阅读讲评：整卷页打开接口（loadPaperBrowseOpen，legacyAnalysis 里带阅读分析）；
// - 阅读原卷划线、加粗：同一接口里的规范卷消费计划，按整卷页同一个投影取这组；
// - 语法填空讲评：整卷页讲评态同一份只读文件 `${assetBase}/analyses/grammar-fill-analysis-v1.json`。
// 取不到讲评就当没讲评（生成函数只出有数据的页），不报错。
import type { AuthLease } from '../../auth/session.ts'
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { loadPaperBrowseOpen } from '../paper-browse/paperBrowseOpenClient.ts'
import { deckGroupKind, deckSourceFromPaper } from '../../../../shared/deck/source.mjs'
import { projectCanonicalConsumerGroup } from '../../../../shared/paper-canonical/consumerProjection.mjs'
import { canonicalModeForGroup } from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { DeckPaperAssetInput, DeckSource } from '../../../../shared/deck/source.d.mts'

export type DeckSourceLoad =
  | { status: 'ready'; source: DeckSource }
  | { status: 'unsupported' }

/** 这组题在题库里的页面（扫码回到题库）。 */
export function deckGroupUrl(paperId: string, groupId: string) {
  const url = new URL('/', window.location.origin)
  url.searchParams.set('view', 'paper-browse')
  url.searchParams.set('paperId', paperId)
  url.searchParams.set('focusGroupId', groupId)
  return url.toString()
}

export async function loadDeckSource(paperId: string, groupId: string, lease: AuthLease, signal: AbortSignal): Promise<DeckSourceLoad> {
  const open = await loadPaperBrowseOpen({ paperId, version: null, reviewRevision: null }, lease, signal)
  const asset = open.sourceAsset as unknown as DeckPaperAssetInput
  const kind = deckGroupKind(asset, groupId)
  if (!kind) return { status: 'unsupported' }
  let grammarFillAnalysis: unknown = null
  if (kind === 'grammar-fill') {
    try {
      const response = await apiFetchKeepingNetworkErrors(`${open.resolvedBase}/analyses/grammar-fill-analysis-v1.json`, { signal })
      grammarFillAnalysis = response.ok ? await response.json() : null
    } catch (error) {
      if (signal.aborted) throw error
      grammarFillAnalysis = null
    }
  }
  signal.throwIfAborted()
  const source = deckSourceFromPaper({
    canonicalGroup: kind === 'reading' ? readingCanonicalGroup(open.canonicalConsumption, groupId) : null,
    asset,
    groupId,
    readingAnalysis: kind === 'reading' ? open.readingAnalysis : null,
    grammarFillAnalysis,
    qrUrl: deckGroupUrl(paperId, groupId),
  })
  return source ? { status: 'ready', source } : { status: 'unsupported' }
}

/** 阅读这组的规范卷投影（原卷划线、加粗用，和整卷页同一个投影）；投影不出来就不画划线，不报错。 */
function readingCanonicalGroup(consumption: Parameters<typeof canonicalModeForGroup>[0], groupId: string) {
  try {
    if (canonicalModeForGroup(consumption, 'reading', groupId) !== 'canonical') return null
    return projectCanonicalConsumerGroup({ consumption, familyContractId: 'reading', groupId }) as Parameters<typeof deckSourceFromPaper>[0]['canonicalGroup']
  } catch {
    return null
  }
}
