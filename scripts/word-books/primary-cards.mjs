// 每个词的主卡（data/vocabulary/word-books/primary-cards-v1.json）：定过的不自动换，要换的写进 changes 带理由。
import { existsSync } from 'node:fs'
import { ROOT, readJson } from './sources.mjs'
import { REGISTERED_BATCHES } from '../sense-assets/registered-batches.mjs'

export const PRIMARY_FILE = 'data/vocabulary/word-books/primary-cards-v1.json'

/** Owner 改教常用义项的词（批次里的 replacedSense）：gaokaoEntryId → 义项。优先于定过的主卡。 */
export function ownerPrimaries() {
  const found = new Map()
  for (const n of REGISTERED_BATCHES) {
    const path = `data/vocabulary/word-books/image-prompts/batch-${String(n).padStart(3, '0')}.json`
    if (!existsSync(new URL(path, ROOT))) continue
    for (const item of readJson(path).items) if (item.replacedSense && item.gaokaoEntryId) found.set(item.gaokaoEntryId, item.otterSenseId)
  }
  return found
}

/**
 * 定下来的主卡：gaokaoEntryId → 现在的义项。并了、搬了的跟着 resolveMove 走；撤了又没去处的是 null。
 * changes 按顺序套：from 要对得上换之前的主卡，理由不能空，免得一行旧记录悄悄换错。
 */
export function settledPrimaries({ primary, changes }, resolveMove) {
  const settled = new Map(Object.entries(primary))
  for (const { gaokaoEntryId, headword, from, to, reason } of changes) {
    const now = settled.get(gaokaoEntryId)
    if (!now || (now !== from && resolveMove(now) !== resolveMove(from))) throw new Error(`${PRIMARY_FILE}：${headword} 的 from ${from} 不是现在的主卡 ${now}`)
    if (!reason?.trim()) throw new Error(`${PRIMARY_FILE}：${headword} 换主卡没写理由`)
    settled.set(gaokaoEntryId, to)
  }
  return new Map([...settled].map(([id, senseId]) => [id, resolveMove(senseId)]))
}
