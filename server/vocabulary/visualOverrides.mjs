// 过生词词条配图覆盖（Owner 2026-12-17 20:36 PT：单词纸每个词都要有好图）。
// 表由 scripts/word-books/build-vocabulary-visuals.mjs 从词书生成，随代码发布（不放 data/，生产的 data/ 是旧副本）。
// 读词条（库里的行、已冻结的生词集快照、公开的听写快照）时换图；库和快照都不改，撤回只要删表。
// direct-sense 图单独和词头一起出；sentence-scene 图离开它画的那句看不懂，所以连卡上的例句一起换成图绑定的那句。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const TABLE_URL = new URL('./visual-overrides-v1.json', import.meta.url)
const EXAMPLE_VERSION = 'word-books-visual-v1'

let overrides = null

function loadOverrides() {
  if (overrides) return overrides
  try {
    const table = JSON.parse(readFileSync(TABLE_URL, 'utf8'))
    overrides = new Map(Object.entries(table?.entries ?? {}))
  } catch (error) {
    console.error(JSON.stringify({ ev: 'vocabulary-visual-overrides-unreadable', error: String(error?.message ?? error) }))
    overrides = new Map()
  }
  return overrides
}

export function vocabularyVisualOverride(entryId) {
  return loadOverrides().get(String(entryId ?? '')) ?? null
}

/**
 * 换掉 visual（保留 key，单词纸和前端清单按 key 找词条），不再带原来的绑定例句。
 * 图是 sentence-scene 时：词条有 example（库里的行、生词集快照）就换成图绑定的那句；
 * 没有 example 的公开快照只换图。
 */
export function applyVocabularyVisualOverride(entry) {
  const override = entry?.visual ? vocabularyVisualOverride(entry.id) : null
  if (!override) return entry
  const { visualExample: _boundExample, ...rest } = entry
  const example = override.example
  const binding = example
    ? {
        mode: 'sentence-scene',
        sentenceId: `candidate-${example.candidateId}`,
        sentenceTextSha256: createHash('sha256').update(example.english).digest('hex'),
        displayContract: override.binding.displayContract,
      }
    : { mode: 'direct-sense', displayContract: override.binding.displayContract }
  const next = {
    ...rest,
    visual: { key: entry.visual.key, version: override.version, path: override.path, alt: override.alt, binding },
  }
  if (example && entry.example) {
    next.example = {
      candidateId: example.candidateId,
      version: EXAMPLE_VERSION,
      english: example.english,
      chinese: example.chinese,
      highlight: example.highlight,
      reviewStatus: 'approved',
    }
    if (entry.exampleSelection) next.exampleSelection = { candidateId: example.candidateId, version: EXAMPLE_VERSION }
  }
  return next
}
