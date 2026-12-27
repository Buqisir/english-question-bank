// 课件台的题库数据（BUB-474）：沿用整卷页已有的只读接口，不加服务端接口。
// - 卷子资产：整卷页打开接口（loadPaperBrowseOpen）。接口里的 legacyAnalysis 只给老卷用，规范卷上是空的，不从那里取讲评；
// - 合段、阅读原卷划线和选项图：同一接口里的规范卷消费计划，按整卷页同一个投影取这组；
// - 讲评：整卷页讲评态同一份只读文件 `${assetBase}/analyses/*.json`。
// 取不到讲评就当没讲评（生成函数只出有数据的页），不报错。
import type { AuthLease } from '../../auth/session.ts'
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import { loadPaperBrowseOpen } from '../paper-browse/paperBrowseOpenClient.ts'
import { deckGroupKind, deckSourceFromPaper } from '../../../../shared/deck/source.mjs'
import { projectCanonicalConsumerGroup } from '../../../../shared/paper-canonical/consumerProjection.mjs'
import { canonicalGroupBlocks } from '../../../../shared/analysis/joinedPassage.mjs'
import { canonicalModeForGroup } from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { DeckGroupKind, DeckPaperAssetInput, DeckSource } from '../../../../shared/deck/source.d.mts'

export type DeckSourceLoad =
  | { status: 'ready'; source: DeckSource }
  | { status: 'unsupported' }

const ANALYSIS_FILES = { reading: 'reading-choice-analysis-v1.json', 'grammar-fill': 'grammar-fill-analysis-v1.json' }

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
  let analysis: unknown = null
  try {
    const response = await apiFetchKeepingNetworkErrors(`${open.resolvedBase}/analyses/${ANALYSIS_FILES[kind]}`, { signal })
    if (response.ok) analysis = await response.json()
    // 没有讲评的卷是 404；别的失败留个记号，免得和「这份卷没有讲评」分不清。
    else if (response.status !== 404) console.error(`[deck-analysis] ${groupId}: ${response.status}`)
  } catch (error) {
    if (signal.aborted) throw error
    console.error(`[deck-analysis] ${groupId}`, error)
  }
  signal.throwIfAborted()
  const source = deckSourceFromPaper({
    ...canonicalContent(open.canonicalConsumption, kind, groupId),
    asset,
    groupId,
    readingAnalysis: kind === 'reading' ? analysis : null,
    grammarFillAnalysis: kind === 'grammar-fill' ? analysis : null,
    qrUrl: deckGroupUrl(paperId, groupId),
  })
  if (source?.unplaced.length) console.error(`[deck-unplaced] ${groupId}: ${source.unplaced.join(' | ')}`)
  return source ? { status: 'ready', source } : { status: 'unsupported' }
}

/** 这组的规范卷段落块（合段用）和阅读投影（划线、加粗、标题、选项图用，和整卷页同一个投影）；取不到就按资产原文出，不报错。 */
function canonicalContent(consumption: Parameters<typeof canonicalModeForGroup>[0], kind: DeckGroupKind, groupId: string): Pick<Parameters<typeof deckSourceFromPaper>[0], 'canonicalBlocks' | 'canonicalGroup'> {
  let canonicalBlocks: ReturnType<typeof canonicalGroupBlocks> = null
  try {
    if (canonicalModeForGroup(consumption, kind, groupId) !== 'canonical') return {}
    canonicalBlocks = canonicalGroupBlocks(consumption, kind, groupId)
    if (kind !== 'reading') return { canonicalBlocks }
    return { canonicalBlocks, canonicalGroup: projectCanonicalConsumerGroup({ consumption, familyContractId: 'reading', groupId }) as Parameters<typeof deckSourceFromPaper>[0]['canonicalGroup'] }
  } catch {
    return { canonicalBlocks }
  }
}
