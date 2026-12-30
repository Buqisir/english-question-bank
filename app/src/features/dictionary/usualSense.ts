import { formSenseOf, isVerbSense, pastTenseOnly } from '../../../../shared/paper-dictionary/formSense.mjs'
import type { OtterEntry } from '../../services/paperDictionary'

/**
 * 小卡给单词列哪个义：本文义；短语领头、别的卷判过同一条短语里的它，用那个；缩写、选项给定的；
 * 词形说了算的（experienced、只能是过去式的 sprang）；短语里的词性（bear fruit 的 bear 不出「熊」）；都没有就排第一的。
 * word 只在短语领头、这一处的单词没判过时有（BUB-765）。
 */
export function usualSenseOf(entry: OtterEntry | null | undefined, { senseId, leadSenseId, surface, before, word }: {
  senseId?: string | null; leadSenseId?: string | null; surface?: string; before?: string; word?: { senseId: string; known: boolean }
}) {
  if (!entry) return undefined
  const find = (id: string | null | undefined) => id ? entry.senses.find(sense => sense.senseId === id) : undefined
  const inPhrase = find(word?.senseId)
  return find(senseId) ?? (word?.known ? inPhrase : undefined) ?? find(leadSenseId)
    ?? (surface ? formSenseOf(entry, surface, before)?.first ?? (pastTenseOnly(entry, surface) ? entry.senses.find(isVerbSense) : undefined) : undefined)
    ?? inPhrase ?? entry.senses[0]
}
