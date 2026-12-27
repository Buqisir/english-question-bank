// 卷面这一处是人名、地名、缩写……（BUB-564，契约 docs/cuts/otter-index/contract.md §7.9）。
// 按处存在 name_mark，锚点同 sense_annotation，但不带词条编号：专名是这一处的事，和挂了哪个词条无关。
// 不碰出现行、义项统计和 generation；只让这一处退出待判。判过本文义的以本文义为准，完形类选项不显示（runtime.mjs）。
import { createHash } from 'node:crypto'
import { sentenceSpans } from './placeMoves.mjs'

/** 和前端 NAME_KIND_LABELS（otterLabels.ts）一一对应。 */
export const NAME_KINDS = Object.freeze(['person', 'animal', 'place', 'shop', 'org', 'work', 'brand', 'dynasty', 'abbr', 'other'])
export const NAME_ACTIONS = Object.freeze(['mark', 'revoke'])
/** 全称从哪来：同一篇原文里有，或通行缩写。 */
export const FULL_SOURCES = Object.freeze(['text', 'common'])
// 题目常问缩写指什么：全称只许挂在原文和录音稿里，题干、选项里只写「缩写」。
const FULL_BLOCKS = new Set(['paragraph', 'transcript'])
const MAX_NAME = 200

export const NAME_MARK_SCHEMA = `
-- Places that are a name (contract §7.9, BUB-564): kept by anchor like sense_annotation, one row per place, no entry.
CREATE TABLE IF NOT EXISTS name_mark (
  paper_id TEXT NOT NULL, group_id TEXT NOT NULL, locator TEXT NOT NULL, sentence INTEGER NOT NULL,
  start_cp INTEGER NOT NULL, end_cp INTEGER NOT NULL, surface TEXT NOT NULL, block_hash TEXT NOT NULL,
  kind TEXT NOT NULL, whole_text TEXT, full_text TEXT, full_from TEXT,
  actor TEXT NOT NULL, reason TEXT, rule_version TEXT NOT NULL, marked_at TEXT NOT NULL,
  PRIMARY KEY (paper_id, group_id, locator, sentence, start_cp, end_cp));
`

const plain = text => text.replace(/[‘’]/gu, "'").replace(/\s+/gu, ' ')
/** text 里有没有 wanted（引号写法、换行不计较），两头不能紧挨着字母或数字：International Loan 里没有 National Loan。 */
export function hasWords(text, wanted, flags = 'u') {
  const words = plain(wanted).replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')
  return new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, flags).test(plain(text))
}
/** 整个名字还在不在这一句里（引号写法、换行不计较）。 */
export function sentenceHasName(block, sentence, whole) {
  const [from, to] = sentenceSpans(block.text, block.sentenceRule ?? null)[sentence - 1] ?? []
  return from !== undefined && hasWords([...block.text].slice(from, to).join(''), whole)
}

// 库文件还没被新代码的写入线程打开过时没有这张表（只读连接先起来，或刚回滚再升级）：当没有标记。
function select(db, sql, args) {
  try { return db.prepare(sql).all(...args) } catch (error) {
    if (/no such table: name_mark/u.test(error.message)) return []
    throw error
  }
}

/** 全称还在不在这个题组的原文、录音稿里（大小写不计较）。返修可能改的是另一段，所以读的时候现查，改回来又有。 */
function groupHasFull(db, paperId, groupId, full) {
  return db.prepare('SELECT block_kind, text FROM block WHERE paper_id = ? AND group_id = ?').all(paperId, groupId)
    .some(block => FULL_BLOCKS.has(block.block_kind) && hasWords(block.text, full, 'iu'))
}

/** 这一块里碰到 [from, to) 的标记，起止换成块内 code point。原文对不上的不给；写着「原文里有」的全称，原文里没有了就只给类别。 */
export function blockNames(db, paperId, { groupId, locator, block, from, to }) {
  const rows = select(db, `SELECT sentence, start_cp, end_cp, surface, kind, whole_text, full_text, full_from FROM name_mark
    WHERE paper_id = ? AND group_id = ? AND locator = ? AND block_hash = ?`, [paperId, groupId, locator, block.block_hash])
  if (!rows.length) return []
  const spans = sentenceSpans(block.text, block.sentence_rule ?? null)
  const chars = [...block.text]
  return rows.flatMap(row => {
    const origin = spans[row.sentence - 1]?.[0]
    if (origin === undefined || chars.slice(origin + row.start_cp, origin + row.end_cp).join('') !== row.surface) return []
    if (origin + row.start_cp >= to || origin + row.end_cp <= from) return []
    // 缩写只写全称；别的写整个名字。和点到的词一样时不重复写。
    const text = row.kind !== 'abbr' ? row.whole_text
      : row.full_from === 'text' && !groupHasFull(db, paperId, groupId, row.full_text) ? null : row.full_text
    return [{ from: origin + row.start_cp, to: origin + row.end_cp, kind: row.kind, ...(text && text !== row.surface ? { text } : {}) }]
  })
}

export const placeKey = (blockKey, sentence, start, end) => JSON.stringify([blockKey, sentence, start, end])
/** 一份卷里现在有效的标记：placeKey 的集合。这几处的单词行不算待判。 */
export function namedPlaces(db, paperId) {
  return new Set(select(db, `SELECT b.block_key, n.sentence, n.start_cp, n.end_cp FROM name_mark n
    JOIN block b ON b.paper_id = n.paper_id AND b.group_id = n.group_id AND b.locator = n.locator AND b.block_hash = n.block_hash
    WHERE n.paper_id = ?`, [paperId]).map(row => placeKey(row.block_key, row.sentence, row.start_cp, row.end_cp)))
}

const digestOf = (header, rows) => `sha256:${createHash('sha256').update(`${header}\n${rows.map(row => JSON.stringify(row)).sort().join('\n')}`).digest('hex')}`
const optionalText = value => value === undefined || value === null || (typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= MAX_NAME)

/**
 * 预演和执行共用，只读。mark 的 rows 每行 { paperId, blockKey, sentence, start, end, surface, blockHash, kind, whole?, full?, fullFrom? }；
 * revoke 不传行：撤掉 ruleVersion 那一批现在还在的全部（返修时搬过位置的也算）。
 * 返回 { action, accepted, rejected, rows, papers, digest }。
 */
export function planNameMarks(db, rows, { action, ruleVersion }) {
  if (!NAME_ACTIONS.includes(action)) throw new TypeError(`unknown name mark action ${action}`)
  const done = (accepted, rejected, header) => ({ action, accepted, rejected, rows: accepted.length,
    papers: new Set(accepted.map(row => row.paperId)).size, digest: digestOf(header, accepted) })
  if (action === 'revoke') {
    return done(select(db, `SELECT paper_id AS paperId, group_id AS groupId, locator, sentence, start_cp AS start, end_cp AS "end", surface
      FROM name_mark WHERE rule_version = ?`, [ruleVersion]).map(row => ({ ...row })), [], `revoke ${ruleVersion}`)
  }
  const blockAt = db.prepare('SELECT group_id, locator, block_kind, block_hash, text, sentence_rule FROM block WHERE paper_id = ? AND block_key = ?')
  const judgedAt = db.prepare(`SELECT 1 FROM occurrence o LEFT JOIN entry e ON e.entry_id = o.entry_id WHERE o.paper_id = ? AND o.block_key = ?
    AND o.sentence = ? AND o.start_cp = ? AND o.end_cp = ? AND o.sense_id IS NOT NULL AND e.kind IS NOT 'phrase' LIMIT 1`)
  // 同一块的好几行只切一次句（预演在主线程上跑）。
  const cuts = new Map()
  const cutOf = (key, block) => cuts.get(key) ?? cuts.set(key, { chars: [...block.text], spans: sentenceSpans(block.text, block.sentence_rule ?? null) }).get(key)
  const fulls = new Map()
  const fullThere = (paperId, groupId, full) => {
    const key = JSON.stringify([paperId, groupId, full])
    return fulls.get(key) ?? fulls.set(key, groupHasFull(db, paperId, groupId, full)).get(key)
  }
  const accepted = []
  const rejected = []
  const seen = new Set()
  for (const row of rows) {
    const refuse = reason => { rejected.push({ row, reason }) }
    const valid = row && [row.paperId, row.blockKey, row.surface, row.blockHash].every(value => typeof value === 'string' && value)
      && [row.sentence, row.start, row.end].every(Number.isInteger) && row.sentence >= 1 && row.start >= 0 && row.end > row.start
      && NAME_KINDS.includes(row.kind) && optionalText(row.whole) && optionalText(row.full)
      && (row.full ? row.kind === 'abbr' && FULL_SOURCES.includes(row.fullFrom) : !row.fullFrom)
    if (!valid) { refuse('incomplete'); continue }
    const key = JSON.stringify([row.paperId, placeKey(row.blockKey, row.sentence, row.start, row.end)])
    if (seen.has(key)) { refuse('duplicate'); continue }
    seen.add(key)
    const block = blockAt.get(row.paperId, row.blockKey)
    if (!block) { refuse('unknownBlock'); continue }
    if (block.block_hash !== row.blockHash) { refuse('blockHashMismatch'); continue }
    const { chars, spans } = cutOf(JSON.stringify([row.paperId, row.blockKey]), block)
    const [origin, until] = spans[row.sentence - 1] ?? []
    if (origin === undefined || origin + row.end > until
      || chars.slice(origin + row.start, origin + row.end).join('') !== row.surface) { refuse('surfaceMismatch'); continue }
    if (row.whole && !hasWords(chars.slice(origin, until).join(''), row.whole)) { refuse('wholeNotFound'); continue }
    if (row.full && !FULL_BLOCKS.has(block.block_kind)) { refuse('fullOutsideText'); continue }
    if (row.fullFrom === 'text' && !fullThere(row.paperId, block.group_id, row.full)) { refuse('fullNotFound'); continue }
    if (judgedAt.get(row.paperId, row.blockKey, row.sentence, row.start, row.end)) { refuse('annotated'); continue }
    // 现在有效的标记不盖：要改先按批撤掉。只对得上旧原文的那种不显示，让位。
    const [held] = select(db, `SELECT block_hash FROM name_mark WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ?
      AND end_cp = ?`, [row.paperId, block.group_id, block.locator, row.sentence, row.start, row.end])
    if (held?.block_hash === block.block_hash) { refuse('alreadyMarked'); continue }
    accepted.push({ paperId: row.paperId, blockKey: row.blockKey, groupId: block.group_id, locator: block.locator, sentence: row.sentence,
      start: row.start, end: row.end, surface: row.surface, blockHash: block.block_hash, kind: row.kind,
      whole: row.whole ?? null, full: row.full ?? null, fullFrom: row.fullFrom ?? null })
  }
  return done(accepted, rejected, `mark ${ruleVersion}`)
}

/** 在调用方的事务里写。rows：planNameMarks 的 accepted。返回实写（撤）的行数。 */
export function applyNameMarks(db, rows, { action, actor, reason, ruleVersion, at }) {
  const place = row => [row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end]
  let changed = 0
  if (action === 'revoke') {
    const remove = db.prepare(`DELETE FROM name_mark WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ?
      AND rule_version = ?`)
    for (const row of rows) changed += Number(remove.run(...place(row), ruleVersion).changes)
    return changed
  }
  const insert = db.prepare(`INSERT OR REPLACE INTO name_mark (paper_id, group_id, locator, sentence, start_cp, end_cp, surface, block_hash, kind,
    whole_text, full_text, full_from, actor, reason, rule_version, marked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const row of rows) {
    changed += Number(insert.run(...place(row), row.surface, row.blockHash, row.kind, row.whole, row.full, row.fullFrom, actor, reason, ruleVersion, at).changes)
  }
  return changed
}
