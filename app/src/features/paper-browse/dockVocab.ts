// 跟随卡片「词汇显色」要的数，和窄窗口「⋯」里的两项（BUB-739）。
import { createElement } from 'react'
import { Palette } from '../../icons'
import type { PaperVocabReport } from '../../services/paperDictionary.ts'
import { offWordsAmongPeers } from '../shared/offWords.ts'
import type { VocabLit } from './selection/vocabMarks.ts'

export type DockVocabCounts = { off: number; late: number; sense: number; /** 超纲词多于多少真题的那句话 */ among: string | null; basis: NonNullable<PaperVocabReport['compare']>['basis'] | null }

/** 这一篇有几个超纲、只在 3100、熟词生义的词（同一个词只算一次，超纲词同一家的也只算一次，生义按用法算，和卷面上标的处数一样）。没核完、报告里没有的篇是 null：不出开关。 */
export function dockVocabCounts(report: PaperVocabReport | null | undefined, groupId: string): DockVocabCounts | null {
  const passage = report?.passages.find(item => item.groupId === groupId)
  if (passage?.status !== 'ready') return null
  const words = (spots: readonly { word: string }[]) => new Set(spots.map(({ word }) => word.toLowerCase().replace(/(?<=[^s])s$/u, ''))).size
  const compare = report?.compare
  const item = compare?.slots[passage.family]?.offWords
  return { off: passage.stat.offWords, late: words(passage.tokens.filter(token => token.colour === 'yellow')), sense: new Set(passage.senses.map(({ senseId }) => senseId)).size, among: offWordsAmongPeers(item), basis: item && compare ? { ...compare.basis, papers: item.papers } : null }
}

/** 窄窗口和手机：「⋯」里可勾选的两项，互斥，再点一次就关。 */
export function vocabMenuItems(counts: DockVocabCounts | null, lit: VocabLit | null, onLit: (next: VocabLit | null) => void) {
  if (!counts) return []
  const item = (key: VocabLit, label: string, description: string) => ({
    key: `vocab-${key}`, label, icon: createElement(Palette, { size: 16, 'aria-hidden': true }), description, checked: lit === key, onSelect: () => onLit(lit === key ? null : key),
  })
  return [
    item('off', '标出超纲词', `红底 ${counts.off} 个${counts.among ? `，${counts.among}` : ''}${counts.late ? `；黄底 ${counts.late} 个只在 3100` : ''}`),
    item('sense', '标出生义词', `蓝底 ${counts.sense} 个，点词看这里的意思`),
  ]
}
