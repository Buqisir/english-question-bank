import type { VocabCompareItem } from '../../services/paperDictionary'

/**
 * 超纲词个数和真题比的那句话（Owner 2026-12-28）：「多于 88% 的真题」。不用最多、中位数、平均。
 * 一个超纲词都没有、没有真题可比时不说，返回 null。
 */
export function offWordsAmongPeers(item: Pick<VocabCompareItem, 'value' | 'above'> | null | undefined): string | null {
  if (!item || item.value === 0 || item.above === undefined) return null
  if (item.above === 100) return '多于所有真题'
  return item.above === 0 ? '真题都不比它少' : `多于 ${item.above}% 的真题`
}
