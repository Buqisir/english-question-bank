// 卷面这一处是人名、地名、缩写……（BUB-564，契约 docs/cuts/otter-index/contract.md §7.9）。
// 按处存在 name_mark，锚点同 sense_annotation，但不带词条编号：专名是这一处的事，和挂了哪个词条无关。
// 不碰出现行、义项统计和 generation；只让这一处退出待判。判过本文义的以本文义为准，完形类选项不显示（runtime.mjs）。
import { createHash } from 'node:crypto'
import { withoutPrintedMarks } from '../../shared/listening-sentences/printedQuestionMarks.mjs'
import { phrasePartsOf } from './phraseCover.mjs'
import { sentenceSpans } from './placeMoves.mjs'
import { leadPhrase } from './quickCard.mjs'

/** 和前端 NAME_KIND_LABELS（otterLabels.ts）一一对应。 */
export const NAME_KINDS = Object.freeze(['person', 'animal', 'place', 'shop', 'org', 'work', 'brand', 'dynasty', 'abbr', 'other'])
export const NAME_ACTIONS = Object.freeze(['mark', 'replace', 'revoke'])
/** 全称从哪来：同一篇原文里有，或通行缩写。 */
export const FULL_SOURCES = Object.freeze(['text', 'common'])
// 题目常问缩写指什么：全称只许挂在原文和录音稿里，题干、选项里只写「缩写」。
const FULL_BLOCKS = new Set(['paragraph', 'transcript'])
const MAX_NAME = 200
const PLAN_ROWS = 20

export const NAME_MARK_SCHEMA = `
-- Places that are a name (contract §7.9, BUB-564): kept by anchor like sense_annotation, one row per place, no entry.
CREATE TABLE IF NOT EXISTS name_mark (
  paper_id TEXT NOT NULL, group_id TEXT NOT NULL, locator TEXT NOT NULL, sentence INTEGER NOT NULL,
  start_cp INTEGER NOT NULL, end_cp INTEGER NOT NULL, surface TEXT NOT NULL, block_hash TEXT NOT NULL,
  kind TEXT NOT NULL, whole_text TEXT, full_text TEXT, full_from TEXT,
  actor TEXT NOT NULL, reason TEXT, rule_version TEXT NOT NULL, marked_at TEXT NOT NULL,
  replaced_json TEXT, -- what 'replace' took away here (judged senses, or the mark before), carried along with the row for the undo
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

/** 早一版建的表没有 replaced_json：补上（可空，瞬时）。 */
export function migrateNameMarks(db) {
  db.exec(NAME_MARK_SCHEMA)
  if (!db.prepare('PRAGMA table_info(name_mark)').all().some(column => column.name === 'replaced_json')) db.exec('ALTER TABLE name_mark ADD COLUMN replaced_json TEXT')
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

// 前后文只比字母和数字：页面上的原文去掉了印着的题号、合过折行、句子后面可能跟着译文，标点空格两边对不齐。
const letters = text => withoutPrintedMarks(plain(text)).replace(/[^\p{Script=Latin}\p{N}]/gu, '').toLowerCase()
const NEAR = 40
// 页面选中的是 Rose’s，标的是 Rose：两边后文都从所有格后面算起。
const withoutTail = text => text.replace(/^['’]s?(?![\p{L}\p{N}])/u, '')
// 整段原文里印着「W:」「Man:」，录音稿一句一块没有：前后文只用到最近的换行或说话人为止。
const TURN = /[\r\n]|(?<![\p{L}\p{N}])\p{Lu}[\p{L}.]{0,11} ?\d?[:：]/u
const sameTurn = { before: text => text.split(new RegExp(TURN, 'gu')).at(-1), after: text => text.split(TURN)[0] }
/** 听力练习页、题本页点的词（没有卷面坐标）：拿词和前后几十个字，在这个题组的录音稿里找到它，再看那几处标了什么。
 *  词没标专名，而它是这里判过的短语里的词时，给那条短语（BUB-765），只给编号；单词自己也判过的，sense 是它的义。
 *  找到不止一处时，每一处都一样才给；有一处什么都没有或不同就不给。返回 { nameMark, phrase, sense? }，没有的是 null。 */
export function nameNear(db, paperId, { groupId, word, before = '', after = '' }) {
  const none = { nameMark: null, phrase: null }
  const wanted = plain(word).replace(/'s?$/u, '')
  if (!wanted) return none
  const [head, tail] = [letters(sameTurn.before(before)).slice(-NEAR), letters(sameTurn.after(withoutTail(after))).slice(0, NEAR)]
  // 这一块里盖住 [from, to) 的出现行：单词的、短语的都在。
  const rowsAt = db.prepare(`SELECT o.entry_id, o.sense_id, o.sentence_start, o.start_cp, o.end_cp, o.parts_json, e.kind, e.headword
    FROM occurrence o LEFT JOIN entry e ON e.entry_id = o.entry_id
    WHERE o.paper_id = ? AND o.block_key = ? AND o.sentence_start + o.start_cp <= ? AND o.sentence_start + o.end_cp >= ?`)
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${wanted.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu')
  // 录音稿一句一块，一个人连说几句时页面给的前后文会跨句：前后几句接起来比。
  const blocks = db.prepare(`SELECT block_key, locator, block_hash, text, sentence_rule FROM block
    WHERE paper_id = ? AND group_id = ? AND block_kind = 'transcript' ORDER BY ordinal`).all(paperId, groupId)
  const lettersOf = blocks.map(block => letters(block.text))
  const found = new Set()
  for (const [i, block] of blocks.entries()) {
    for (const match of block.text.replace(/[‘’]/gu, "'").matchAll(pattern)) {
      const end = match.index + match[0].length
      const left = lettersOf.slice(0, i).join('') + letters(block.text.slice(0, match.index))
      const right = letters(withoutTail(block.text.slice(end))) + lettersOf.slice(i + 1).join('')
      // 页面给的那一段可能只有这一句，比原文短；到了这个题组的头尾时原文更短。
      if (!(left.endsWith(head) || head.endsWith(left)) || !(right.startsWith(tail) || tail.startsWith(right))) continue
      const from = [...block.text.slice(0, match.index)].length
      const to = from + [...match[0]].length
      const rows = rowsAt.all(paperId, block.block_key, from, to)
      const words = rows.filter(row => row.kind !== 'phrase' && row.sentence_start + row.start_cp === from && row.sentence_start + row.end_cp === to)
      // 判过本文义的单词：名字不给；在判过的短语里时短语仍领头，单词的义一起给，排第二行（BUB-765）。
      const judged = words.find(row => row.sense_id)
      const name = blockNames(db, paperId, { groupId, locator: block.locator, block, from, to }).find(item => item.from === from && item.to === to)
      if (judged && name) return none
      const phrases = name ? [] : rows.filter(row => row.kind === 'phrase' && row.sense_id && phrasePartsOf(row.parts_json, row.start_cp, row.end_cp)
        .some(([start, end]) => row.sentence_start + start <= from && to <= row.sentence_start + end)).map(row => ({ ...row, inText: true }))
      // 短语占的字数和词头一样多，中间没夹别的词：占着的每个词都是它自己的（left behind 的 left 按词形挂在「左边的」上，也算）。
      const chars = [...block.text]
      const allOwn = row => phrasePartsOf(row.parts_json, row.start_cp, row.end_cp)
        .flatMap(([start, end]) => chars.slice(row.sentence_start + start, row.sentence_start + end).join('').split(/[\s-]+/u)).length === row.headword.split(/[\s-]+/u).length
      const phrase = phrases[leadPhrase(phrases, { surface: match[0], headword: row => allOwn(row) ? row.headword.split(/[\s-]+/u)[0] : words[0]?.headword })]
      if (!name && !phrase) return none
      found.add(JSON.stringify(name ? { nameMark: { kind: name.kind, ...(name.text ? { text: name.text } : {}) }, phrase: null }
        : { nameMark: null, phrase: { entryId: phrase.entry_id, senseId: phrase.sense_id },
          ...(judged ? { sense: { entryId: judged.entry_id, senseId: judged.sense_id } } : {}) }))
    }
  }
  return found.size === 1 ? JSON.parse([...found][0]) : none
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

// 一处现在生效的单词判义：标注表里的原行（七选五选项库的别名定位也算；对不上原文的不算）和出现行上的义项。
export function judgementsReader(db) {
  const annotations = db.prepare(`SELECT a.* FROM sense_annotation a LEFT JOIN entry e ON e.entry_id = a.entry_id WHERE a.paper_id = ? AND a.group_id = ?
    AND a.locator = ? AND a.sentence = ? AND a.start_cp = ? AND a.end_cp = ? AND e.kind IS NOT 'phrase' ORDER BY a.entry_id`)
  const occurrences = db.prepare(`SELECT o.entry_id, o.sense_id FROM occurrence o LEFT JOIN entry e ON e.entry_id = o.entry_id WHERE o.paper_id = ?
    AND o.block_key = ? AND o.sentence = ? AND o.start_cp = ? AND o.end_cp = ? AND o.sense_id IS NOT NULL AND e.kind IS NOT 'phrase'`)
  return (paperId, block, [sentence, start, end], surface) => ({
    annotations: [block.locator, ...JSON.parse(block.aliases_json ?? '[]') ?? []]
      .flatMap(locator => annotations.all(paperId, block.group_id, locator, sentence, start, end))
      .filter(row => row.block_hash ? row.block_hash === block.block_hash : row.surface === surface).map(row => ({ ...row })),
    occurrences: occurrences.all(paperId, block.block_key, sentence, start, end).map(row => ({ ...row })),
  })
}
const MARK_AT = 'paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ?'
const oldMarkOk = old => old && typeof old === 'object' && NAME_KINDS.includes(old.kind) && optionalText(old.whole) && optionalText(old.full)

/** 撤一批：places 给了就只看那几处（写入时按块再核）。换过的几处（replaced_json）把原来的放回现在的位置；
 *  放不回去的（notRestored）标记照撤：rejudged 后来又判过，reworded 原文变了，senseGone 旧义项词条里没有了，
 *  notACandidate 这一处后来标了误配、已不挂那个词条。
 *  整份卷现在不在库里（撤下、没配成）的不动，拒收为 unknownBlock，等卷回来再撤。 */
function* planRevokeSteps(db, places, { ruleVersion, senseUsable = () => true }) {
  const markAt = db.prepare(`SELECT * FROM name_mark WHERE ${MARK_AT} AND rule_version = ?`)
  const marks = places ? places.flatMap(row => markAt.get(row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end, ruleVersion) ?? [])
    : select(db, 'SELECT * FROM name_mark WHERE rule_version = ?', [ruleVersion])
  const blockAt = db.prepare('SELECT block_key, group_id, locator, block_hash, text, sentence_rule, aliases_json FROM block WHERE paper_id = ? AND group_id = ? AND locator = ?')
  const hasBlocks = db.prepare('SELECT 1 FROM block WHERE paper_id = ? LIMIT 1')
  const judgementsAt = judgementsReader(db)
  const candidateAt = db.prepare('SELECT 1 FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ? LIMIT 1')
  const accepted = []
  // 这一批标过、后来又被别的批换掉的：要先撤后一批，这里报出来。
  const rejected = places ? [] : select(db, `SELECT paper_id paperId, group_id groupId, locator, sentence, start_cp start, end_cp "end", surface, rule_version ruleVersion
    FROM name_mark WHERE rule_version <> ? AND json_extract(replaced_json, '$.mark.rule_version') = ?`, [ruleVersion, ruleVersion]).map(row => ({ row: { ...row }, reason: 'replacedLater' }))
  const notRestored = []
  for (const [i, mark] of marks.entries()) {
    if (i && i % PLAN_ROWS === 0) yield
    const { paper_id: paperId, group_id: groupId, locator, sentence, start_cp: start, end_cp: end, surface } = mark
    const row = { paperId, groupId, locator, sentence, start, end, surface }
    const replaced = mark.replaced_json ? JSON.parse(mark.replaced_json) : null
    if (!replaced) { accepted.push(row); continue }
    const block = blockAt.get(paperId, groupId, locator)
    if (!block && !hasBlocks.get(paperId)) { rejected.push({ row, reason: 'unknownBlock' }); continue }
    const origin = block && sentenceSpans(block.text, block.sentence_rule ?? null)[sentence - 1]?.[0]
    const now = block && judgementsAt(paperId, block, [sentence, start, end], surface)
    const reason = block?.block_hash !== mark.block_hash || origin === undefined
      || [...block.text].slice(origin + start, origin + end).join('') !== surface ? 'reworded'
      : now.annotations.length || now.occurrences.length ? 'rejudged'
        : replaced.senses && !senseUsable(replaced.senses[0].sense_id) ? 'senseGone'
          : replaced.senses && !candidateAt.get(paperId, block.block_key, sentence, start, end, replaced.senses[0].entry_id) ? 'notACandidate' : null
    if (reason) {
      notRestored.push({ row, reason, old: replaced.senses?.[0].sense_id ?? replaced.mark.kind })
      accepted.push({ ...row, notRestored: reason })
      continue
    }
    // 没搬过：标注逐行原样放回。搬过：只放回那一条，跟着标记现在的位置和原文走。
    const at = { group_id: groupId, locator, sentence, start_cp: start, end_cp: end, block_hash: mark.block_hash }
    const stayed = Object.entries(at).every(([column, value]) => replaced.at[column] === value)
    accepted.push({ ...row, blockKey: block.block_key, restore: {
      ...(replaced.senses ? { senses: stayed ? replaced.senses : [{ ...replaced.senses[0], ...at, surface }] } : {}),
      ...(replaced.mark ? { mark: { ...replaced.mark, ...at, surface } } : {}),
    } })
  }
  return { accepted, rejected, notRestored }
}

/**
 * 预演和执行共用，只读。mark 的 rows 每行 { paperId, blockKey, sentence, start, end, surface, blockHash, kind, whole?, full?, fullFrom? }；
 * replace 多带 old：这一处现在的义项编号（撤掉判义、改标专名），或现在的标记 { kind, whole?, full? }（改类别、改名字）；和现在的不一样就拒收 oldMismatch。
 * revoke 不传行：撤掉 ruleVersion 那一批现在还在的全部（返修时搬过位置的也算）。
 * 返回 { action, accepted, rejected, rows, papers, digest, notRestored? }。每 PLAN_ROWS 行 yield 一次，让调用方让出线程。
 */
export function* planNameMarkSteps(db, rows, { action, ruleVersion, senseUsable }) {
  if (!NAME_ACTIONS.includes(action)) throw new TypeError(`unknown name mark action ${action}`)
  const done = (accepted, rejected, header, more = {}) => ({ action, accepted, rejected, rows: accepted.length,
    papers: new Set(accepted.map(row => row.paperId)).size, digest: digestOf(header, accepted), ...more })
  if (action === 'revoke') {
    const { accepted, rejected, notRestored } = yield* planRevokeSteps(db, rows, { ruleVersion, senseUsable })
    return done(accepted, rejected, `revoke ${ruleVersion}`, { notRestored })
  }
  const blockAt = db.prepare('SELECT block_key, group_id, locator, block_kind, block_hash, text, sentence_rule, aliases_json FROM block WHERE paper_id = ? AND block_key = ?')
  const judgementsAt = judgementsReader(db)
  // 同一块的好几行只切一次句。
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
  for (const [i, row] of rows.entries()) {
    if (i && i % PLAN_ROWS === 0) yield
    const refuse = reason => { rejected.push({ row, reason }) }
    const valid = row && [row.paperId, row.blockKey, row.surface, row.blockHash].every(value => typeof value === 'string' && value)
      && [row.sentence, row.start, row.end].every(Number.isInteger) && row.sentence >= 1 && row.start >= 0 && row.end > row.start
      && NAME_KINDS.includes(row.kind) && optionalText(row.whole) && optionalText(row.full)
      && (row.full ? row.kind === 'abbr' && FULL_SOURCES.includes(row.fullFrom) : !row.fullFrom)
      && (action !== 'replace' || (typeof row.old === 'string' ? /^[^#]+#[^#]+$/u.test(row.old) : oldMarkOk(row.old)))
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
    const place = [row.sentence, row.start, row.end]
    const judged = judgementsAt(row.paperId, block, place, row.surface)
    const at = { group_id: block.group_id, locator: block.locator, sentence: row.sentence, start_cp: row.start, end_cp: row.end, block_hash: block.block_hash }
    const [held] = select(db, `SELECT * FROM name_mark WHERE ${MARK_AT}`, [row.paperId, block.group_id, block.locator, ...place])
    const live = held?.block_hash === block.block_hash ? held : null
    // 同一批在同一处换两次，整批撤回只退得了一层。
    if (action === 'replace' && live?.rule_version === ruleVersion) { refuse('sameBatch'); continue }
    let replaced = null
    if (action === 'replace' && typeof row.old === 'string') {
      // 出现行上的义项、标注表里的行都要正好是 old 这一条：别的词条也判过的，撤了一条名字仍不显示。
      const [entryId] = row.old.split('#')
      const [first] = judged.annotations
      if (judged.occurrences.length !== 1 || judged.occurrences[0].sense_id !== row.old || first?.sense_id !== row.old
        || judged.annotations.some(item => item.entry_id !== entryId)) {
        rejected.push({ row, reason: 'oldMismatch', now: judged.occurrences.map(item => item.sense_id) })
        continue
      }
      replaced = { at, senses: judged.annotations, ...(live ? { mark: { ...live } } : {}) }
    } else {
      if (judged.occurrences.length) { refuse('annotated'); continue }
      if (action === 'replace') {
        if (!live || live.kind !== row.old.kind || (live.whole_text ?? null) !== (row.old.whole ?? null) || (live.full_text ?? null) !== (row.old.full ?? null)) {
          rejected.push({ row, reason: 'oldMismatch', now: live ? { kind: live.kind, whole: live.whole_text, full: live.full_text } : null })
          continue
        }
        replaced = { at, mark: { ...live } }
      // 现在有效的标记不盖：要改走 replace。只对得上旧原文的那种不显示，让位。
      } else if (live) { refuse('alreadyMarked'); continue }
    }
    accepted.push({ paperId: row.paperId, blockKey: row.blockKey, groupId: block.group_id, locator: block.locator, sentence: row.sentence,
      start: row.start, end: row.end, surface: row.surface, blockHash: block.block_hash, kind: row.kind,
      whole: row.whole ?? null, full: row.full ?? null, fullFrom: row.fullFrom ?? null, ...(replaced ? { old: row.old, replaced } : {}) })
  }
  return done(accepted, rejected, `${action} ${ruleVersion}`)
}

/** 一口气算完：写入的事务里再核一遍、脚本和检查用。 */
export function planNameMarks(db, rows, options) {
  const steps = planNameMarkSteps(db, rows, options)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** 这几行里要动义项的位置（出现行、统计要跟着改）：[blockKey, 句, 起, 止]。 */
export const sensePlaces = rows => rows.filter(row => row.replaced?.senses || row.restore?.senses)
  .map(row => [row.blockKey, row.sentence, row.start, row.end])

/** 在调用方的事务里写，出现行的统计由调用方更新（sensePlaces）。rows：planNameMarks 的 accepted。返回实写（撤）的行数；哪一步对不上就抛错，整个事务退回。 */
export function applyNameMarks(db, rows, { action, actor, reason, ruleVersion, at }) {
  const place = row => [row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end]
  const one = (result, what) => { if (Number(result.changes) !== 1) throw new Error(`name mark ${what}: ${result.changes} rows changed, expected 1`) }
  const put = (table, row) => {
    const columns = Object.keys(row)
    one(db.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(row)), `insert ${table}`)
  }
  // 换掉的、放回的都记日志，旧行原样留着（entry_id 在改类别时为空）。
  const log = (row, name, entryId, detail) => db.prepare(`INSERT INTO sense_misfit_log (at, action, paper_id, group_id, locator, sentence, start_cp, end_cp,
    entry_id, block_hash, actor, reason, rule_version, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(at, name, ...place(row), entryId ?? '', row.blockHash ?? null, actor, reason, ruleVersion, JSON.stringify(detail))
  const position = row => [row.paperId, row.blockKey, row.sentence, row.start, row.end]
  for (const row of rows) {
    if (action === 'revoke') {
      one(db.prepare(`DELETE FROM name_mark WHERE ${MARK_AT} AND rule_version = ?`).run(...place(row), ruleVersion), 'revoke')
      const { restore, notRestored } = row
      if (restore?.mark) put('name_mark', restore.mark)
      for (const sense of restore?.senses ?? []) put('sense_annotation', sense)
      if (restore?.senses) {
        const [{ entry_id: entryId, sense_id: senseId, source }] = restore.senses
        const hit = db.prepare(`SELECT id, candidate_group FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ?
          AND end_cp = ? AND entry_id = ?`).get(...position(row), entryId)
        // 替换后整卷重配过，歧义候选又回来了：和当初判义时一样只留这一条。
        if (hit && hit.candidate_group !== null) db.prepare('DELETE FROM occurrence WHERE paper_id = ? AND candidate_group = ? AND id <> ?').run(row.paperId, hit.candidate_group, hit.id)
        if (hit) db.prepare('UPDATE occurrence SET sense_id = ?, sense_source = ?, ambiguous = 0, candidate_group = NULL WHERE id = ?').run(senseId, source, hit.id)
      }
      if (restore || notRestored) log(row, 'name-undo', restore?.senses?.[0].entry_id, { restore: restore ?? null, notRestored: notRestored ?? null })
      continue
    }
    for (const sense of row.replaced?.senses ?? []) {
      one(db.prepare(`DELETE FROM sense_annotation WHERE ${MARK_AT} AND entry_id = ? AND sense_id = ?`).run(sense.paper_id, sense.group_id, sense.locator,
        sense.sentence, sense.start_cp, sense.end_cp, sense.entry_id, sense.sense_id), 'replace')
    }
    if (row.replaced?.senses) {
      one(db.prepare(`UPDATE occurrence SET sense_id = NULL, sense_source = NULL WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ?
        AND end_cp = ? AND entry_id = ? AND sense_id = ?`).run(...position(row), row.old.split('#')[0], row.old), 'replace occurrence')
    }
    put('name_mark', { paper_id: row.paperId, group_id: row.groupId, locator: row.locator, sentence: row.sentence, start_cp: row.start, end_cp: row.end,
      surface: row.surface, block_hash: row.blockHash, kind: row.kind, whole_text: row.whole, full_text: row.full, full_from: row.fullFrom, actor, reason,
      rule_version: ruleVersion, marked_at: at, replaced_json: row.replaced ? JSON.stringify(row.replaced) : null })
    if (row.replaced) log(row, 'name-replace', row.replaced.senses?.[0].entry_id, { replaced: row.replaced, kind: row.kind, whole: row.whole, full: row.full })
  }
  return rows.length
}
