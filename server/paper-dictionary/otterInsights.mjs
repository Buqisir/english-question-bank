// 獭獭词典第二档：篇章词汇难度、真题高频搭配、完形常同组选项、听真题里怎么读、导题疑似错字。
// 方案 https://claude.ai/artifact/DTp31GLMv9yP9pRnr3cy79 。全部是确定性统计，只读第 1 期出现索引
// （index.db 只读句柄，表见 docs/cuts/otter-index/contract.md），不写库、不调模型。
// 可见范围沿用索引口径：软发布卷只给 viewer.staff；答案派生数据（选项对错、答案行）一律不用。

import { splitSentences } from '../../shared/paper-selection/segmentation.mjs'

export const INSIGHTS_VERSION = 'otter-insights-1'

const cpSlice = (text, from, to) => [...text].slice(from, to).join('')

const WORD = /[A-Za-z]+(?:['’][A-Za-z]+)*/gu
const PASSAGE_TYPES = ['reading', 'cloze', 'grammarFill', 'sevenChoices']
const visibleSql = viewer => viewer?.staff ? '1 = 1' : "p.visibility = 'public'"

// ---------- 篇章词汇难度 ----------

// 分界线 = 真题同题型篇章「词族算认识」覆盖率的四分位（上四分位以上为易，下四分位以下为难）。
// 2026-12-10 用仓库里 34 份真题（阅读 129 篇、完形 33 篇、七选五 34 篇）实测得出，生产全库补录后重算换版本。
// 语法填空篇数不够（2 篇），暂不分档，只给数字。
export const DIFFICULTY_BANDS = Object.freeze({
  version: 'vocab-band-1',
  basis: '真题四分位，2026-12-10 仓库样卷',
  byGroupType: Object.freeze({
    reading: Object.freeze({ easy: 0.963, hard: 0.925, median: 0.947 }),
    cloze: Object.freeze({ easy: 0.978, hard: 0.951, median: 0.97 }),
    sevenChoices: Object.freeze({ easy: 0.978, hard: 0.95, median: 0.97 }),
  }),
})

const INFLECTION = [['ies', 'y'], ['ied', 'y'], ['es', ''], ['s', ''], ['ed', ''], ['ed', 'e'], ['ing', ''], ['ing', 'e'],
  ["'s", ''], ['’s', '']]
// 只收常见、意义透明的派生词缀（规划线程建议：词缀白名单）。
const DERIVATION = [['ily', 'y'], ['ally', 'al'], ['ically', 'ic'], ['ly', ''], ['iness', 'y'], ['ness', ''], ['ers', ''], ['ers', 'e'],
  ['er', ''], ['er', 'e'], ['ors', ''], ['or', ''], ['ments', ''], ['ment', ''], ['ful', ''], ['less', ''], ['able', ''], ['able', 'e'],
  ['ation', 'ate'], ['ation', 'e'], ['ation', ''], ['ions', 'e'], ['ions', ''], ['ion', 'e'], ['ion', ''], ['ity', 'e'],
  ['ive', 'e'], ['ive', ''], ['ists', ''], ['ist', ''], ['al', ''], ['ial', 'y'], ['ic', ''], ['ics', ''], ['ism', ''],
  ['ance', ''], ['ence', ''], ['ant', ''], ['ent', ''], ['ize', ''], ['ise', ''], ['en', ''], ['y', ''], ['ual', '']]
const PREFIXES = ['un', 'in', 'im', 'dis', 're', 'mis', 'over', 'under', 'non']

const CONTRACTION = /^(.+?)(?:'(?:s|re|ve|ll|d|m)|n't)$/u
const PRONOUN_I = new Set(['i', "i'm", "i've", "i'll", "i'd"])

const IRREGULAR = { did: 'do', does: 'do', was: 'be', were: 'be', is: 'be', are: 'be', has: 'have', had: 'have',
  could: 'can', would: 'will', should: 'shall', might: 'may', wo: 'will', ca: 'can' }

// 去一层词缀后的候选词干（含双写辅音还原）。
function stems(word, rules) {
  const out = []
  for (const [suffix, replace] of rules) {
    if (!word.endsWith(suffix)) continue
    const stem = word.slice(0, -suffix.length)
    out.push(stem + replace)
    if (stem.length > 3 && stem.at(-1) === stem.at(-2)) out.push(stem.slice(0, -1))
  }
  return out.filter(stem => stem.length >= 3)
}

// 屈折一层 + 派生至多两层（observations → observation → observe，educational → education → educate）。
function reduce(word, known, depth = 0) {
  if (known.has(word)) return word
  if (IRREGULAR[word] && known.has(IRREGULAR[word])) return IRREGULAR[word]
  if (depth === 0) {
    for (const stem of stems(word, INFLECTION)) {
      const base = reduce(stem, known, 1)
      if (base) return base
    }
  }
  if (depth >= 3) return null
  for (const stem of stems(word, DERIVATION)) {
    const base = known.has(stem) ? stem : reduce(stem, known, depth + 1)
    if (base) return base
  }
  return null
}

/**
 * 词形是否能还原到已知词条：缩写（it's、didn't）、屈折、白名单派生（至多两层）、常见前缀（去前缀后须是已知词
 * 或其屈折形式，防止 invasive → vase 这种拆错）。返回还原到的词头，找不到为 null。
 */
export function familyBase(fold, known) {
  const word = fold.toLowerCase().replace(/’/gu, "'").replace(/^'+|'+$/gu, '')
  if (known.has(word)) return word
  if (PRONOUN_I.has(word)) return 'i'
  const contraction = CONTRACTION.exec(word)
  if (contraction) return reduce(contraction[1], known)
  const bySuffix = reduce(word, known)
  if (bySuffix) return bySuffix
  for (const prefix of PREFIXES) {
    if (!word.startsWith(prefix) || word.length - prefix.length < 4) continue
    const rest = word.slice(prefix.length)
    const base = known.has(rest) ? rest : stems(rest, INFLECTION).find(stem => known.has(stem))
    if (base) return base
  }
  return null
}

// 句首（前面只有引号、括号、空白）的大写词不算专名。
function sentenceInitial(text, stray) {
  return cpSlice(text, stray.sentence_start, stray.sentence_start + stray.start_cp).replace(/[\s"“‘'(（[—–-]/gu, '') === ''
}

function bandFor(groupType, coverage) {
  const band = DIFFICULTY_BANDS.byGroupType[groupType]
  if (!band || coverage === null) return null
  return coverage >= band.easy ? 'easy' : coverage < band.hard ? 'hard' : 'medium'
}

/**
 * 一份卷每篇正文的词汇画像。known = 课标词头集合（小写）。
 * 分母：正文里的英文词，去掉句中大写的专名和带数字的词。认识 = 命中课标词条；词族 = 能还原到课标词；其余为超纲。
 */
export function passageDifficulty(index, paperId, { viewer, known, minTokens = 60 } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const paper = db.prepare(`SELECT p.paper_id, p.tier FROM paper_index p WHERE p.paper_id = ? AND p.status = 'indexed' AND ${visibleSql(viewer)}`)
    .get(paperId)
  if (!paper) return null
  const blocks = db.prepare(`SELECT block_key, group_id, group_type, text FROM block
    WHERE paper_id = ? AND block_kind = 'paragraph' AND group_type IN (${PASSAGE_TYPES.map(() => '?').join(', ')})
    ORDER BY ordinal`).all(paperId, ...PASSAGE_TYPES)
  const groups = new Map()
  for (const block of blocks) {
    if (!groups.has(block.group_id)) {
      groups.set(block.group_id, { groupId: block.group_id, groupType: block.group_type, keys: new Set(), sentences: 0,
        words: 0, known: 0, family: 0, proper: 0, off: new Map(), familyWords: new Map() })
    }
    const group = groups.get(block.group_id)
    group.keys.add(block.block_key)
    group.sentences += Math.max(1, splitSentences(block.text).length)
  }
  const hitWords = db.prepare(`SELECT o.block_key, COUNT(*) AS n FROM occurrence o JOIN entry e ON e.entry_id = o.entry_id
    WHERE o.paper_id = ? AND o.role = 'passage' AND e.kind = 'word' AND e.lists_json <> '[]'
      AND (o.ambiguous = 0 OR o.id = (SELECT MIN(id) FROM occurrence c WHERE c.paper_id = o.paper_id AND c.candidate_group = o.candidate_group))
    GROUP BY o.block_key`).all(paperId)
  const byBlock = new Map(hitWords.map(row => [row.block_key, row.n]))
  const strays = db.prepare('SELECT block_key, surface, fold, sentence_start, start_cp FROM stray_word WHERE paper_id = ?').all(paperId)
  const blockText = new Map(blocks.map(block => [block.block_key, block.text]))
  for (const group of groups.values()) {
    for (const key of group.keys) group.known += byBlock.get(key) ?? 0
  }
  const groupOf = new Map()
  for (const group of groups.values()) for (const key of group.keys) groupOf.set(key, group)
  for (const stray of strays) {
    const group = groupOf.get(stray.block_key)
    if (!group || !/^[A-Za-z][A-Za-z'’-]*$/u.test(stray.fold)) continue
    if (/^\p{Lu}/u.test(stray.surface) && !sentenceInitial(blockText.get(stray.block_key) ?? '', stray)) { group.proper++; continue }
    const base = familyBase(stray.fold, known)
    const bucket = base ? group.familyWords : group.off
    const key = base ? `${stray.fold}→${base}` : stray.fold
    bucket.set(key, (bucket.get(key) ?? 0) + 1)
    if (base) group.family++
  }
  const passages = []
  for (const group of groups.values()) {
    const offCount = [...group.off.values()].reduce((a, b) => a + b, 0)
    group.words = group.known + group.family + offCount
    if (group.words < minTokens) continue
    const coverage = (group.known + group.family) / group.words
    passages.push({
      groupId: group.groupId, groupType: group.groupType, words: group.words,
      coverage: round(coverage), strictCoverage: round(group.known / group.words),
      offSyllabus: [...group.off].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([word, count]) => ({ word, count })),
      familyKnown: [...group.familyWords].map(([pair, count]) => ({ word: pair.split('→')[0], base: pair.split('→')[1], count })),
      properNouns: group.proper,
      avgSentenceWords: round(group.words / Math.max(1, group.sentences), 1),
      band: bandFor(group.groupType, coverage),
    })
  }
  return { paperId, tier: paper.tier, bandVersion: DIFFICULTY_BANDS.version, passages }
}

/** 用真题重新算四分位分界线（补录后跑一次，结果写回 DIFFICULTY_BANDS 并换版本号）。 */
export function calibrateBands(index, { known } = {}) {
  const papers = index.db.prepare("SELECT paper_id FROM paper_index WHERE tier = 'gaokao' AND status = 'indexed' AND visibility = 'public'").all()
  const byType = {}
  for (const { paper_id: paperId } of papers) {
    for (const passage of passageDifficulty(index, paperId, { viewer: null, known, minTokens: 80 })?.passages ?? []) {
      (byType[passage.groupType] ??= []).push(passage.coverage)
    }
  }
  return Object.fromEntries(Object.entries(byType).map(([type, values]) => {
    values.sort((a, b) => a - b)
    const at = q => values[Math.min(values.length - 1, Math.floor(q * (values.length - 1)))]
    return [type, { n: values.length, hard: at(0.25), median: at(0.5), easy: at(0.75) }]
  }).filter(([, band]) => band.n >= 20))
}

// ---------- 真题高频搭配（logDice） ----------

// 功能词只在紧挨着时算（effect on、interested in），实词在前后 4 个词以内且不跨逗号、分号。
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'be', 'is', 'are', 'was', 'were', 'been', 'and', 'or', 'but', 'to', 'of',
  'in', 'on', 'at', 'by', 'for', 'with', 'from', 'about', 'into', 'as', 'it', 'its', 'this', 'that', 'these', 'those',
  'he', 'she', 'they', 'we', 'you', 'i', 'his', 'her', 'their', 'our', 'my', 'your', 'not', 'do', 'does', 'did', 'have',
  'has', 'had', 'will', 'would', 'can', 'could', 'so', 'if', 'than', 'then', 'there', 'what', 'which', 'who', 'all'])
const PREPOSITIONS = new Set(['to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'about', 'into', 'over', 'against'])
const WINDOW = 4
// 上限：最常见的实词在千份卷规模下也只取前这么多对，避免同步查询卡住服务（结果仍按版本缓存）。
const MAX_PAIR_ROWS = 60000

export function logDice(fxy, fx, fy) {
  return 14 + Math.log2((2 * fxy) / (fx + fy))
}


function gapBetween(sentence, leftEnd, rightStart) {
  const between = cpSlice(sentence, leftEnd, rightStart)
  return { words: (between.match(WORD) ?? []).length, broken: /[,;:—–()"“”]/u.test(between) }
}

/**
 * 一个词条在正文里前后常见的词。f 按「段落内容哈希 + 句序」去重，同一篇文章被多份卷复用只算一次；
 * 只保留至少 minPairs 次、来自至少 minArticles 篇不同文章的搭配。
 */
export function collocations(index, entryId, { viewer, headwordOf, minPairs = 3, minArticles = 2, limit = 10 } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const vis = visibleSql(viewer)
  // 功能词本身不出搭配（the、be 的「搭配」没有教学意义，且命中最多、最费时）。
  if (FUNCTION_WORDS.has(String(headwordOf?.(entryId) ?? '').toLowerCase())) {
    return { entryId, version: INSIGHTS_VERSION, frequency: null, before: [], after: [], skipped: 'function-word' }
  }
  // 一条 SQL 取出目标词所在句子里的全部单词命中（按 paper_id + ordinal + sentence 走 occurrence_paper 索引），
  // 不再逐句查询。
  const rows = db.prepare(`SELECT t.paper_id, t.block_key, t.sentence, t.sentence_start, t.start_cp AS t_start,
      t.end_cp AS t_end, o.entry_id, o.start_cp, o.end_cp, b.block_hash, b.text, b.group_id
    FROM occurrence t
    JOIN paper_index p ON p.paper_id = t.paper_id
    JOIN block b ON b.paper_id = t.paper_id AND b.block_key = t.block_key
    JOIN occurrence o ON o.paper_id = t.paper_id AND o.ordinal = t.ordinal AND o.sentence = t.sentence
      AND o.block_key = t.block_key
    JOIN entry e ON e.entry_id = o.entry_id
    WHERE t.entry_id = ? AND t.role = 'passage' AND t.ambiguous = 0 AND ${vis}
      AND o.entry_id <> t.entry_id AND o.ambiguous = 0 AND e.kind = 'word'
    LIMIT ${MAX_PAIR_ROWS}`).all(entryId)
  const articleOf = articleKeys(db)
  const counted = new Set()
  const pairs = new Map()
  const sentenceTexts = new Map()
  for (const row of rows) {
    // 同一篇文章被多份卷复用：段落哈希 + 句序 + 位置相同的一对只算一次。
    const once = `${row.block_hash}#${row.sentence}#${row.t_start}#${row.entry_id}#${row.start_cp}`
    if (counted.has(once)) continue
    counted.add(once)
    const side = row.end_cp <= row.t_start ? 'before' : row.start_cp >= row.t_end ? 'after' : null
    if (!side) continue
    const sentenceKey = `${row.paper_id}\u0000${row.block_key}\u0000${row.sentence}`
    if (!sentenceTexts.has(sentenceKey)) sentenceTexts.set(sentenceKey, cpSlice(row.text, row.sentence_start))
    const sentenceText = sentenceTexts.get(sentenceKey)
    const gap = side === 'before' ? gapBetween(sentenceText, row.end_cp, row.t_start)
      : gapBetween(sentenceText, row.t_end, row.start_cp)
    const word = headwordOf?.(row.entry_id)?.toLowerCase() ?? row.entry_id
    const functional = FUNCTION_WORDS.has(word)
    if (gap.broken || gap.words > (functional ? 0 : WINDOW)) continue
    if (functional && !(side === 'after' && PREPOSITIONS.has(word))) continue
    const pairKey = `${side}:${row.entry_id}`
    if (!pairs.has(pairKey)) pairs.set(pairKey, { side, entryId: row.entry_id, count: 0, articles: new Set(), examples: [] })
    const pair = pairs.get(pairKey)
    pair.count++
    pair.articles.add(articleOf(row.paper_id, row.group_id))
    if (pair.examples.length < 2) pair.examples.push({ paperId: row.paper_id, groupId: row.group_id, blockKey: row.block_key, sentence: row.sentence })
  }
  const freq = entryFrequencies(db, [entryId, ...[...pairs.values()].map(pair => pair.entryId)], vis)
  const fx = freq.get(entryId) ?? 0
  const ranked = side => [...pairs.values()]
    .filter(pair => pair.side === side && pair.count >= minPairs && pair.articles.size >= minArticles)
    .map(pair => ({ entryId: pair.entryId, count: pair.count, articles: pair.articles.size,
      score: round(logDice(pair.count, fx, freq.get(pair.entryId) ?? pair.count), 2), examples: pair.examples }))
    .sort((a, b) => b.score - a.score || b.count - a.count)
    .slice(0, limit)
  return { entryId, version: INSIGHTS_VERSION, frequency: fx, truncated: rows.length >= MAX_PAIR_ROWS,
    before: ranked('before'), after: ranked('after') }
}

// 一篇文章 = 题组第一段的内容哈希；被多份卷复用的同一篇文章只算一篇。
function articleKeys(db) {
  const statement = db.prepare(`SELECT block_hash FROM block WHERE paper_id = ? AND group_id = ? AND block_kind = 'paragraph'
    ORDER BY ordinal LIMIT 1`)
  const cache = new Map()
  return (paperId, groupId) => {
    const key = `${paperId}\u0000${groupId}`
    if (!cache.has(key)) cache.set(key, statement.get(paperId, groupId)?.block_hash ?? key)
    return cache.get(key)
  }
}

// 词条在正文里的次数，按「段落哈希 + 句序 + 位置」去重；按 400 个一批一条 SQL。
function entryFrequencies(db, entryIds, vis) {
  const ids = [...new Set(entryIds)]
  const out = new Map(ids.map(id => [id, 0]))
  for (let i = 0; i < ids.length; i += 400) {
    const batch = ids.slice(i, i + 400)
    const rows = db.prepare(`SELECT o.entry_id, COUNT(DISTINCT b.block_hash || '#' || o.sentence || '#' || o.start_cp) AS n
      FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      JOIN paper_index p ON p.paper_id = o.paper_id
      WHERE o.entry_id IN (${batch.map(() => '?').join(', ')}) AND o.role = 'passage' AND o.ambiguous = 0 AND ${vis}
      GROUP BY o.entry_id`).all(...batch)
    for (const row of rows) out.set(row.entry_id, row.n)
  }
  return out
}

// ---------- 完形常同组选项 ----------

/**
 * 同一道完形题里和这个词一起做选项的词。按题组正文哈希去重（同一篇完形被多份卷复用只算一次）；
 * 至少 minTimes 次、来自至少 minArticles 篇不同文章、首个义项词性相同。不读选项对错。
 */
export function clozeCoOptions(index, entryId, { viewer, posOf, minTimes = 3, minArticles = 2, limit = 8 } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const vis = visibleSql(viewer)
  const questions = db.prepare(`SELECT DISTINCT o.paper_id, b.question_id, b.group_id
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    JOIN paper_index p ON p.paper_id = o.paper_id
    WHERE o.entry_id = ? AND o.role = 'option' AND o.ambiguous = 0 AND b.group_type = 'cloze' AND ${vis}`).all(entryId)
  const articleOf = articleKeys(db)
  const optionsOf = db.prepare(`SELECT DISTINCT o.entry_id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    JOIN entry e ON e.entry_id = o.entry_id
    WHERE o.paper_id = ? AND b.question_id = ? AND b.block_kind = 'option' AND o.ambiguous = 0 AND e.kind = 'word'`)
  const seen = new Set()
  const tally = new Map()
  const pos = posOf?.(entryId) ?? null
  for (const question of questions) {
    const article = articleOf(question.paper_id, question.group_id)
    // question_id 按卷区分、题号也可能被改；复用的同一篇完形按「文章哈希 + 这道题的选项词集合」去重。
    const options = optionsOf.all(question.paper_id, question.question_id).map(row => row.entry_id).sort()
    const key = `${article}#${options.join(',')}`
    if (seen.has(key)) continue
    seen.add(key)
    for (const other of options) {
      if (other === entryId) continue
      if (pos && posOf(other) && posOf(other) !== pos) continue
      if (!tally.has(other)) tally.set(other, { entryId: other, times: 0, articles: new Set(), example: null })
      const item = tally.get(other)
      item.times++
      item.articles.add(article)
      item.example ??= { paperId: question.paper_id, groupId: question.group_id, questionId: question.question_id }
    }
  }
  const items = [...tally.values()].filter(item => item.times >= minTimes && item.articles.size >= minArticles)
    .sort((a, b) => b.times - a.times || a.entryId.localeCompare(b.entryId)).slice(0, limit)
    .map(({ articles, ...item }) => ({ ...item, articles: articles.size }))
  return { entryId, version: INSIGHTS_VERSION, questions: seen.size, items }
}

// ---------- 听真题里怎么读 ----------

/**
 * 听力原文里含这个词的句子。时间和连读标记由调用方按卷取（listeningFor(paperId) →
 * { sentences: Map<sourceSentenceId, {start,end,textSha}>, marks: Map<sourceSentenceId, mark[]>, audioUrl }），
 * 原文摘要对不上的句子不出，和连读接口同口径。
 */
export function heardSentences(index, entryId, { viewer, listeningFor, limit = 5, perPaper = 1, maxPapers = 30 } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const rows = db.prepare(`SELECT o.paper_id, o.sentence_start, o.start_cp, o.end_cp, b.text, b.source_sentence_id,
      b.source_text_sha, b.group_id, p.tier, p.year, p.short_title
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    JOIN paper_index p ON p.paper_id = o.paper_id
    WHERE o.entry_id = ? AND b.block_kind = 'transcript' AND o.ambiguous = 0 AND ${visibleSql(viewer)}`).all(entryId)
  // 先按真题、年份、句长排好，再逐卷读讲评文件，凑够 limit 就停，不读全部候选卷。
  const ranked = rows.map(row => {
    const words = (row.text.match(WORD) ?? []).length
    return { row, rank: [row.tier === 'gaokao' ? 0 : 1, -(row.year ?? 0), words >= 6 && words <= 20 ? 0 : 1] }
  }).sort((a, b) => compareRank(a.rank, b.rank))
  const cache = new Map()
  const perPaperCount = new Map()
  const items = []
  let truncated = false
  for (const { row } of ranked) {
    if ((perPaperCount.get(row.paper_id) ?? 0) >= perPaper) continue
    if (!cache.has(row.paper_id)) {
      if (cache.size >= maxPapers) { truncated = true; break }
      cache.set(row.paper_id, listeningFor?.(row.paper_id) ?? null)
    }
    const listening = cache.get(row.paper_id)
    const timing = listening?.sentences.get(row.source_sentence_id)
    if (!timing || timing.textSha !== row.source_text_sha) continue
    // 索引偏移是句内 code point；换成 block 内 UTF-16，和连读标记同口径。只留和目标词相交或紧挨着的标记。
    const [from, to] = utf16Range(row.text, row.sentence_start + row.start_cp, row.sentence_start + row.end_cp)
    const marks = (listening.marks.get(row.source_sentence_id) ?? []).filter(mark => mark.to >= from - 1 && mark.from <= to + 1)
    perPaperCount.set(row.paper_id, (perPaperCount.get(row.paper_id) ?? 0) + 1)
    items.push({
      paperId: row.paper_id, groupId: row.group_id, shortTitle: row.short_title, tier: row.tier, year: row.year,
      sentenceId: row.source_sentence_id, text: row.text, target: [from, to], start: timing.start, end: timing.end,
      audioUrl: listening.audioUrl ?? null, accent: listening.accent?.get?.(row.source_sentence_id) ?? null, marks,
    })
    if (items.length >= limit) break
  }
  // shown = 本次给出的句数（凑够 limit 就停，不是全库总数）；truncated = 读满卷数上限后停下。
  return { entryId, version: INSIGHTS_VERSION, shown: items.length, truncated, items }
}

function utf16Range(text, startCp, endCp) {
  const points = [...text]
  return [points.slice(0, startCp).join('').length, points.slice(0, endCp).join('').length]
}

function compareRank(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

// ---------- 导题疑似识别错字 ----------

/**
 * 卷里不在任何词条里、底层词典也查不到、又和某个常见词只差一个字母的小写词，多半是识别错字。
 * isRealWord(fold) 由调用方用底层词典给；commonForms = 课标词条的词头和词形（小写）。只告警，不挡发布。
 */
export function lexicalSuspects(index, paperId, { isRealWord, commonForms, limit = 50 } = {}) {
  const db = index?.db
  if (!db) return null
  const rows = db.prepare(`SELECT s.surface, s.fold, s.block_key, s.sentence, s.start_cp, b.group_id
    FROM stray_word s JOIN block b ON b.paper_id = s.paper_id AND b.block_key = s.block_key
    WHERE s.paper_id = ?`).all(paperId)
  const byLength = new Map()
  for (const form of commonForms) {
    if (!byLength.has(form.length)) byLength.set(form.length, [])
    byLength.get(form.length).push(form)
  }
  const out = new Map()
  for (const row of rows) {
    const fold = row.fold.toLowerCase()
    if (/^\p{Lu}/u.test(row.surface) || /\d/u.test(fold) || fold.length < 4 || fold.includes("'")) continue
    if (isRealWord?.(fold)) continue
    const suggestions = []
    // 识别错字多是认错一个字母：等长的替换候选排在前面。
    for (const length of [fold.length, fold.length - 1, fold.length + 1]) {
      for (const form of byLength.get(length) ?? []) if (withinOneEdit(fold, form)) suggestions.push(form)
    }
    if (!suggestions.length) continue
    if (!out.has(fold)) out.set(fold, { word: row.surface, suggestions: suggestions.slice(0, 3), places: [] })
    out.get(fold).places.push({ groupId: row.group_id, blockKey: row.block_key, sentence: row.sentence, start: row.start_cp })
  }
  return { paperId, version: INSIGHTS_VERSION, items: [...out.values()].slice(0, limit) }
}

/** 编辑距离是否 ≤1（替换、插入、删除一个字母，或相邻两个字母对调）。 */
export function withinOneEdit(a, b) {
  if (a === b) return false
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits
