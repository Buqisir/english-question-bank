// 单元包预制流水线的公共部分：已学词口径、句子分析（A 原样用 / B 加注 / C 改编）、选句、出题。
// 规格：单元包规格 https://claude.ai/artifact/EP29cVopCvSpShFxQKG2G6 （Owner 2026-12-10 13:11 PT 同意，六件事按建议定）。
// 预制时跑，结果写成每单元一份只读 JSON；运行时不调模型、不跑这里的代码。
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { splitSentences } from '../../shared/paper-selection/segmentation.mjs'
import { indexSentences } from '../../shared/paper-selection/indexSentences.mjs'
import { hashPhraseBlock } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { createStrayClassifier, knownWordForms, offSyllabusTier } from '../../shared/paper-dictionary/strayWord.mjs'
import { createIndexMatcher, readMatchEntries } from '../../server/paper-dictionary/otterIndexer.mjs'
import { indexedWordEntry } from '../../server/paper-dictionary/otterMatch.mjs'
import { isStandardSearchForm } from '../../server/paper-dictionary/store.mjs'

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const PACK_SCHEMA = 'unit-pack-v1'
export const RULE_VERSION = 'unit-pack-rules-1'
const readJson = file => JSON.parse(readFileSync(path.resolve(rootDir, file), 'utf8'))
const DATA = 'data/vocabulary/unit-pack'

// ---------- 数据 ----------

export function loadData() {
  // 教材分单元词表不进公开仓库（Owner 12-10 19:24 PT）：放服务器数据目录或 /mnt/project-files/unit-learning/data/，
  // 用 EQB_UNIT_PACK_TEXTBOOK 指过去。verify 用 test-fixtures/unit-pack/textbook-fixture-v1.json（手写夹具）。
  const textbookFile = process.env.EQB_UNIT_PACK_TEXTBOOK
  if (!textbookFile) throw new Error('需要环境变量 EQB_UNIT_PACK_TEXTBOOK 指向教材分单元词表 pep-2019-units-v1.json（不在仓库里：服务器数据目录或 /mnt/project-files/unit-learning/data/）')
  const textbook = readJson(textbookFile)
  const topics = readJson(`${DATA}/pep-2019-unit-topics-v1.json`)
  const grammar = readJson(`${DATA}/pep-2019-unit-grammar-v1.json`)
  const affixes = readJson(`${DATA}/inferable-affixes-v1.json`)
  const entryDir = path.join(rootDir, 'server/paper-dictionary/otter-data/entries')
  const entries = new Map()
  for (const name of readdirSync(entryDir)) {
    if (!name.endsWith('.json')) continue
    const entry = JSON.parse(readFileSync(path.join(entryDir, name), 'utf8'))
    entries.set(entry.entryId, entry)
  }
  const extra = readJson('server/paper-dictionary/otter-data/extra-entries.json').entries
  const matchEntries = readMatchEntries(rootDir)
  // 超纲词升的词条（indexTier offSyllabus，BUB-596）不进这里的匹配：它们照旧走游离词那套规则（专名、可推断、超进度），
  // 有了词条不改变哪些词算没学过。
  const learnable = Object.assign(new Map([...matchEntries].filter(([, entry]) => !offSyllabusTier(entry))), { sharedForms: matchEntries.sharedForms, pointedForms: matchEntries.pointedForms })
  const match = createIndexMatcher(learnable)
  const classify = createStrayClassifier({
    known: knownWordForms(matchEntries, isStandardSearchForm),
    lemmas: readJson('shared/paper-dictionary/data/ecdict-lemmas.json').lemmas,
  })
  // 教材词表里 entryId 为空、但词典后来补上的词条（beg、due… 12-10 a2379fa8），按词头补挂。
  for (const unit of textbook.units) {
    for (const item of unit.items) {
      if (item.entryId || item.isPhrase || item.properNoun) continue
      const guess = `w:${item.headword.toLowerCase()}`
      if (entries.has(guess)) { item.entryId = guess; item.match = 'filled-by-headword' }
    }
  }
  return { textbook, topics, grammar, affixes, entries, extra, matchEntries, match, classify }
}

// ---------- 已学词 ----------

// 专项表（数词、月份、星期、民族）只给了原形；可数名词的复数也算已学：seconds、hundreds、Mondays、Germans
// （12-10 Fable 抽查 seconds 被加注「秒」）。只认下面这几类，节日、地名里拆出来的普通词（roll、party、river…）不加。
const PLURAL_OK = /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(thir|four|fif|six|seven|eigh|nine)teen|(twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|\w+teenth|\w+tieth|hundredth|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|april|june|july|august|september|october|november|december|african|american|asian|australian|canadian|european|german|indian|italian|russian|singaporean|zealander)$/u
export function specialPlurals(specialForms) {
  return specialForms.filter(f => PLURAL_OK.test(f)).map(f => (/[^aeiou]y$/u.test(f) ? `${f.slice(0, -1)}ies` : /x$/u.test(f) ? `${f}es` : `${f}s`))
}

// 学到 order 这个单元为止的已学范围 = 义务教育词（yiwuLists）+ 专项表词形 + 教材顺序到本单元为止的全部单元词（含白体、短语）。
export function knownAt(data, order) {
  const entries = new Set()
  const forms = new Set([...data.textbook.yiwuSpecialForms, ...specialPlurals(data.textbook.yiwuSpecialForms)])
  for (const entry of data.entries.values()) if (entry.yiwuLists?.length) entries.add(entry.entryId)
  const laterPhrases = new Set()
  for (const unit of data.textbook.units) {
    for (const item of unit.items) {
      if (item.properNoun) continue
      if (unit.order > order) {
        if (item.entryId && data.entries.get(item.entryId)?.kind === 'phrase') laterPhrases.add(item.entryId)
        continue
      }
      if (item.entryId) entries.add(item.entryId)
      if (!item.isPhrase) forms.add(item.headword.toLowerCase().replace(/\s*\(.*\)$/u, ''))
    }
  }
  for (const phrase of [...laterPhrases]) if (entries.has(phrase)) laterPhrases.delete(phrase)
  // 词头和已学词条的标准词形都算已学（可推断派生要用它找词干）。
  const headwords = new Set(forms)
  for (const id of entries) {
    const entry = data.entries.get(id)
    if (!entry || entry.kind === 'phrase') continue
    headwords.add(entry.headword.toLowerCase())
    for (const variant of entry.variants ?? []) headwords.add(String(variant).toLowerCase())
  }
  return { order, entries, forms, headwords, laterPhrases }
}

// 规格的「可推断」：已学词加 -ly/-ness/-ful/-less/un-/-er/-tion 得到的词。返回 { base, affix } 或 null。
export function inferable(fold, known, affixes, entries = null) {
  const min = affixes.minStem ?? 3
  // 派生词自己是词条时，要有词缀该给的词性（-ly 副词、-ness/-tion 名词、-ful/-less 形容词），否则不是这层派生关系。
  const own = entries?.get(`w:${fold}`)
  const hasPos = pos => !own?.senses?.length || own.senses.some(s => String(s.pos ?? '').replace(/\.$/u, '').split(/[/&,\s]+/u).includes(pos))
  for (const { affix, strip, restore, pos } of affixes.suffixes) {
    if (!fold.endsWith(strip) || fold.length - strip.length < min) continue
    if (pos && !hasPos(pos)) continue
    const stem = fold.slice(0, -strip.length)
    for (const tail of restore) {
      const base = tail === '*double' ? (/(.)\1$/u.test(stem) ? stem.slice(0, -1) : null) : stem + tail
      if (base && base.length >= min && known.headwords.has(base)) return { base, affix }
    }
  }
  for (const { affix, strip } of affixes.prefixes) {
    const base = fold.slice(strip.length)
    if (fold.startsWith(strip) && base.length >= min && known.headwords.has(base)) return { base, affix }
  }
  return null
}

// ---------- 句子分析 ----------

const cp = text => Array.from(text)
const GLOSS_AFTER = /^\s*[（(][^）)]{0,24}\p{Script=Han}/u

// 句首大写、归为超纲的写法是不是专名：没有 x: 词条，或 x: 词条标了 name（Beijing、Shakespeare、Mars；BUB-596 起
// 专名也有释义，有没有词条不再说明它是不是普通词）。原词的词条优先于还原后的词形（Mars 不看 mar）。
const isNameOrUnlisted = ({ extra, entries }, fold, lemma) => {
  if (entries.has(`w:${fold}`) || entries.has(`w:${lemma || fold}`)) return false // 升成词条的超纲词，x: 那条已撤
  const entry = extra[`x:${fold}`] ?? extra[`x:${lemma || fold}`]
  return !entry || entry.name === true
}

const partsKnown = (word, known) => word.split('-').every(part => [part, part.replace(/s$/u, '')].some(p => known.headwords.has(p) || known.forms.has(p)))
function knownByHeadword(data, known, entryId, fold) {
  const head = data.entries.get(entryId)?.headword?.toLowerCase()
  if (!head) return false
  const others = data.matchEntries.sharedForms?.[head] ?? []
  if (others.some(id => id !== entryId && known.entries.has(id))) return true
  // 拆开看不出意思的（hands-on、down-to-earth，indexTier opaque）仍算没学过。
  return data.entries.get(entryId).indexTier === 'compound' && [head, fold].some(word => word.includes('-') && partsKnown(word, known))
}

// 一句话里每个词是否已学。只分析一句（传进来的就是句子文本）；返回超进度、可推断、原卷自带中文注、专名。
export function analyzeSentence(text, data, known, { target = null } = {}) {
  const rows = data.match('unit-pack', { raw: text, groupId: 'unit-pack', kind: 'paragraph', id: 'p', hash: hashPhraseBlock(text) })
  const chars = cp(text)
  const abs = row => [row.sentenceStart + row.start, row.sentenceStart + row.end]
  const firstWordAt = new Set()
  for (const sentence of splitSentences(text)) {
    const lead = cp(text.slice(0, sentence.start + sentence.text.length - sentence.text.trimStart().length)).length
    let at = lead
    while (at < chars.length && !/[\p{L}\p{N}]/u.test(chars[at])) at++
    firstWordAt.add(at)
  }
  // 所有格的行只盖名词（monarch’s 盖 monarch），词尾后面的注释也算这个词的。
  const glossedAt = end => GLOSS_AFTER.test(chars.slice(end).join('').replace(/^['‘’]s?(?![\p{L}\p{N}])/iu, ''))
  // 连着两个以上大写开头的词（Heatherwick Studio、Henning Noske）按专名算。
  const wordSpans = [...text.matchAll(/\p{Script=Latin}[\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{M}\p{N}]+)*/gu)].map(m => {
    const start = cp(text.slice(0, m.index)).length
    return { start, capital: /^\p{Lu}/u.test(m[0]), length: m[0].length }
  })
  const inCapitalRun = start => {
    const i = wordSpans.findIndex(w => w.start === start)
    if (i < 0) return false
    // 夹在两个大写词中间的小写短词（Marco te Brömmelstroet、Leonardo da Vinci）也算专名的一部分。
    if (!wordSpans[i].capital) return wordSpans[i].length <= 3 && wordSpans[i - 1]?.capital && wordSpans[i + 1]?.capital
    return wordSpans[i - 1]?.capital || wordSpans[i + 1]?.capital
  }
  const isTarget = (s, e) => target && s < target.end && target.start < e
  const spans = new Map()
  const phraseRows = []
  for (const row of rows) {
    if (data.match.phraseIds.has(row.entryId)) { phraseRows.push(row); continue }
    const key = abs(row).join(':')
    if (!spans.has(key)) spans.set(key, { start: abs(row)[0], end: abs(row)[1], surface: row.surface, entryIds: [] })
    spans.get(key).entryIds.push(row.entryId)
  }
  const tokens = []
  for (const span of spans.values()) {
    const fold = span.surface.toLowerCase()
    let status = 'known'
    let info = null
    if (isTarget(span.start, span.end)) status = 'target'
    else if (span.entryIds.some(id => known.entries.has(id)) || known.forms.has(fold)) status = 'known'
    else if (inCapitalRun(span.start)) status = 'proper'
    else if (glossedAt(span.end)) status = 'glossed'
    else if ((info = inferable(fold, known, data.affixes, data.entries))) status = 'inferable'
    // 升词条不该把会的词变成没学过：按词头再看一遍（paintings → painting，painting 又是已学的 paint 的词形），
    // 各段都学过的连字符词也算（year-old），和没有词条时一个口径。
    else if (span.entryIds.some(id => knownByHeadword(data, known, id, span.surface.toLowerCase()))) status = 'known'
    else if ((info = span.entryIds.map(id => data.entries.get(id)?.headword?.toLowerCase()).filter(head => head && head !== fold)
      .map(head => inferable(head, known, data.affixes, data.entries)).find(Boolean))) status = 'inferable'
    else status = 'beyond'
    tokens.push({ ...span, fold, kind: 'word', status, ...(info ? { base: info.base, affix: info.affix } : {}),
      ...(status === 'beyond' ? { lemma: data.entries.get(span.entryIds[0])?.headword ?? fold } : {}) })
  }
  for (const stray of rows.strays ?? []) {
    const [start, end] = [stray.sentenceStart + stray.start, stray.sentenceStart + stray.end]
    const surface = stray.surface
    const fold = stray.fold
    let status
    let info = null
    let lemma = fold
    const result = data.classify(fold)
    const capital = /^\p{Lu}/u.test(surface)
    if (isTarget(start, end)) status = 'target'
    else if (/\p{N}/u.test(fold) || !/\p{Script=Latin}/u.test(fold) || /\p{N}/u.test(chars[start - 1] ?? '') || fold.length === 1) status = 'known' // 40th 的 th、£520m 的 m、e. g.
    else if (inCapitalRun(start) && !capital) status = 'proper'
    else if (capital && (!firstWordAt.has(start) || inCapitalRun(start) || (result.kind === 'offList' && isNameOrUnlisted(data, fold, result.lemma)))) status = 'proper'
    else if (known.forms.has(fold) || known.headwords.has(fold)) status = 'known'
    else if (glossedAt(end)) status = 'glossed'
    else if (['contraction', 'inflection'].includes(result.kind) && result.base && known.entries.has(result.base)) status = 'known'
    else if (result.kind === 'compound' && fold.includes('-') && partsKnown(fold, known)) status = 'known'
    else if ((info = inferable(fold, known, data.affixes, data.entries))) status = 'inferable'
    else if (result.kind === 'offList' && result.lemma && (known.forms.has(result.lemma) || known.headwords.has(result.lemma))) status = 'known'
    else {
      status = 'beyond'
      lemma = result.kind === 'offList' ? (result.lemma || fold) : (data.entries.get(result.base)?.headword ?? fold)
    }
    tokens.push({ start, end, surface, fold, kind: 'stray', status, strayKind: result.kind, entryIds: result.entryId ? [result.entryId] : [],
      ...(info ? { base: info.base, affix: info.affix } : {}), ...(status === 'beyond' ? { lemma } : {}) })
  }
  // 短语按整体算：后面单元才学的短语算一个超进度项（它的词各自已学也一样）。
  for (const row of phraseRows) {
    if (!known.laterPhrases.has(row.entryId)) continue
    const [start, end] = abs(row)
    if (isTarget(start, end)) continue
    tokens.push({ start, end, surface: row.surface, fold: row.surface.toLowerCase(), kind: 'phrase', status: 'beyond',
      entryIds: [row.entryId], lemma: data.entries.get(row.entryId)?.headword ?? row.surface })
  }
  tokens.sort((a, b) => a.start - b.start || b.end - a.end)
  const beyond = []
  const seen = new Set()
  for (const token of tokens.filter(t => t.status === 'beyond')) {
    if (seen.has(token.lemma)) continue
    seen.add(token.lemma)
    beyond.push(token)
  }
  const words = (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length
  return { tokens, beyond, words, level: beyond.length === 0 ? 'A' : beyond.length <= 2 ? 'B' : 'C' }
}

// ---------- 候选句 ----------

const GAP = /_{2,}|＿|\(\s*\d{1,2}\s*\)|（\s*\d{1,2}\s*）|\b\d{1,2}\s*\.\s*(?=\s|$)/u
const PRONOUN_START = /^["“‘']?(?:He|She|They|It|This|That|These|Those|Him|Her|Them|His|Their|Its)\b/u

export function sentenceText(blockText, sentence) {
  const part = indexSentences(blockText)[sentence - 1]
  return part ? part.text.trim() : null
}

// 原文里的列表符号（● • ▪）去掉；两句之间漏了空格（meal.This）时只取目标词所在的那一句。at 是目标词的 code point 区间。
export function tidySentence(text, at) {
  let chars = Array.from(text)
  let shift = 0
  const lead = /^[●•▪◆■·]\s*/u.exec(text)?.[0]
  if (lead) { shift = Array.from(lead).length; chars = chars.slice(shift) }
  let start = at.start - shift
  let end = at.end - shift
  if (start < 0) return null
  const joined = chars.join('')
  const cuts = [0]
  for (const m of joined.matchAll(/(?<=[a-z\p{Script=Han})）][.!?]["”’]?)(?=["“]?\p{Lu})/gu)) cuts.push(Array.from(joined.slice(0, m.index)).length)
  cuts.push(chars.length)
  for (let i = 0; i < cuts.length - 1; i++) {
    if (start >= cuts[i] && end <= cuts[i + 1]) {
      const piece = chars.slice(cuts[i], cuts[i + 1])
      const lead2 = piece.join('').match(/^\s*/u)[0].length
      return { text: piece.join('').trim(), at: { start: start - cuts[i] - lead2, end: end - cuts[i] - lead2 } }
    }
  }
  return null
}

// 规格「先筛掉不能用的句子」。返回原因或 null（可用）。
export function rejectReason(text, words) {
  if (!text) return 'missing'
  if (GAP.test(text)) return 'gap'
  if (/\p{Ll}{3,}\p{Lu}\p{Ll}/u.test(text)) return 'glued-words' // fuel cellsHydrogen：标题和正文粘在一起
  if (/(?:^|\s)(?:\p{Lu}|Dr|Mr|Mrs|Ms|St|Prof|Jr|Sr)\.["”’]?$/u.test(text)) return 'cut-at-initial'
  if (words < 8) return 'too-short'
  if (words > 28) return 'too-long'
  if (/\p{Script=Han}/u.test(text.replace(/[（(][^）)]*[）)]/gu, ''))) return 'chinese'
  if (!/^["“‘'(]?[\p{Lu}\d]/u.test(text)) return 'not-sentence-start'
  if (!/[.!?]["”’')]?$/u.test(text)) return 'not-sentence-end'
  return null
}

export const normalizeSentence = text => text.toLowerCase().replace(/[“”"‘’']/gu, '').replace(/\s+/gu, ' ').trim()

// 某个目标词（词条或不在出现索引里的白体词）在语料里的全部出现处，带句子文本和出处。
// 同形歧义行（skies 既可能是 sky 也可能是 ski）没判义前不算。
export function collectOccurrences(index, data, item, { audience = 'public', tiers = ['gaokao'] } = {}) {
  const db = index.db
  const visible = audience === 'staff' ? "('public','staff')" : "('public')"
  const tierList = tiers.map(t => `'${t === 'gaokao' ? 'gaokao' : 'mock'}'`).join(',')
  const base = `JOIN block b ON b.paper_id = x.paper_id AND b.block_key = x.block_key
    JOIN paper_index p ON p.paper_id = x.paper_id
    WHERE p.status = 'indexed' AND p.visibility IN ${visible} AND p.tier IN (${tierList})
      AND b.block_kind IN ('paragraph', 'transcript')
      AND COALESCE(b.group_type, '') <> 'errorCorrection' AND COALESCE(b.group_id, '') NOT LIKE '%error-correction%'`
  // 短文改错题组的原文是故意设错的病句（12-10 走查确认），不能当例句。
  const cols = `x.paper_id AS paperId, x.block_key AS blockKey, x.sentence, x.sentence_start AS sentenceStart,
    x.start_cp AS start, x.end_cp AS end, x.surface, b.text AS blockText, b.block_kind AS blockKind, b.group_id AS groupId,
    b.group_type AS groupType, b.paragraph_id AS paragraphId, b.source_sentence_id AS sourceSentenceId, b.block_hash AS blockHash,
    p.year, p.tier, p.title, p.short_title AS shortTitle, p.version_name AS versionName, p.visibility`
  let rows = []
  if (item.entryId && data.matchEntries.get(item.entryId) && isIndexed(data, item.entryId)) {
    rows = db.prepare(`SELECT ${cols}, x.sense_id AS senseId, x.ambiguous FROM occurrence x ${base} AND x.entry_id = ? AND x.ambiguous = 0`).all(item.entryId)
  } else if (!item.isPhrase) {
    const entry = item.entryId ? data.entries.get(item.entryId) : null
    const forms = new Set([item.headword.toLowerCase()])
    if (entry) for (const f of [entry.headword, ...(entry.variants ?? []), ...(entry.forms ?? []).map(f => f.form)]) forms.add(String(f).toLowerCase())
    const list = [...forms].filter(f => !/\s/u.test(f))
    if (list.length) {
      rows = db.prepare(`SELECT ${cols}, NULL AS senseId, 0 AS ambiguous FROM stray_word x ${base}
        AND x.fold IN (${list.map(() => '?').join(',')})`).all(...list)
    }
  }
  // sentenceCount：这段切出几句，段落译文按句配对时要中英句数相等。
  return rows.map(row => ({ ...row, text: sentenceText(row.blockText, row.sentence), sentenceCount: indexSentences(row.blockText).length, blockText: undefined }))
}

const isIndexed = (data, entryId) => {
  const entry = data.matchEntries.get(entryId)
  if (!entry) return false
  if (entry.kind === 'phrase') return true
  // 课标词根（curriculumRoot）、升了词条的派生/合成词（indexTier）也进索引（同 otterMatch.indexedWordEntry）。
  return indexedWordEntry(entry) || Boolean(entry.textbookLists?.length)
}

// 本地造库工具会把月考、模拟卷标成 gaokao：按卷名再滤一道（Fable 验收 12-10，paper-960d0f8d）。
export const isMockTitle = title => /月考|联考|模拟|[一二三四]模|质检|调研|诊断|适应性/u.test(String(title ?? ''))

// 出处短卷名，统一成「年份 + 卷名」（Fable 验收 12-10）：卷名按卷面原名（新高考 / 新课标 / 全国 不互改），
// 罗马数字两边留空格（新课标 I 卷）、甲乙丙紧贴（全国甲卷）、浙江卷写「浙江 1 月」。
// 卷名里认不出卷别时（如「2021年普通高等学校招生全国统一考试英语」）才按 paperId 推：-i / -ii、national-a/b、jia/yi/bing、zhejiang/zj。
const ROMAN = { i: 'I', ii: 'II', iii: 'III' }
const ZJ_MONTH = { jan: 1, jun: 6, jul: 7 }
const LETTER = { a: '甲', b: '乙', c: '丙', jia: '甲', yi: '乙', bing: '丙' }
export function cleanTitle({ paperId, title, shortTitle, year }) {
  const id = String(paperId ?? '')
  const yearOf = String(year ?? /(20\d\d)/u.exec(id)?.[1] ?? '').trim()
  const texts = [shortTitle, title].map(t => String(t ?? '').normalize('NFKC').replace(/Ⅱ/gu, 'II').replace(/Ⅰ/gu, 'I'))
  for (const text of texts) {
    const vol = /(新高考|新课标|全国)\s*(?:全国)?\s*(III|II|I|甲|乙|丙)\s*卷?/u.exec(text)
    if (vol) return `${yearOf} ${vol[1]}${/I/u.test(vol[2]) ? ` ${vol[2]} ` : vol[2]}卷`.trim()
  }
  const zj = /(?:zj|zhejiang)-(jan|jun|jul)|zj-\d{4}-(jan|jun|jul)/u.exec(id)
  if (zj) return `${yearOf} 浙江 ${ZJ_MONTH[zj[1] ?? zj[2]]} 月`
  for (const text of texts) {
    const zjText = /浙江\s*(?:卷)?\s*[(（]?\s*(\d{1,2})\s*月/u.exec(text)
    if (zjText) return `${yearOf} 浙江 ${zjText[1]} 月`
  }
  const series = /-(i{1,3}|national-([abc])|jia|yi|bing)$/u.exec(id)
  if (series) {
    if (series[2] || LETTER[series[1]]) return `${yearOf} 全国${LETTER[series[2] ?? series[1]]}卷`
    const name = Number(yearOf) <= 2022 ? '新高考' : Number(yearOf) <= 2025 ? '新课标' : '全国'
    return `${yearOf} ${name} ${ROMAN[series[1]]} 卷`
  }
  // 模拟卷：年份只留一个（「2024 2025 湖南…」「2026 2025 黄冈…」），括号里的版本、别名说明去掉，只留「(三)」这类序号（12-10 Fable）。
  const clean = String(shortTitle || title || '').normalize('NFKC').replace(/[-－]?答案版/gu, '').replace(/高考真题|英语试卷|英语试题|试卷/gu, '')
    .replace(/^(?:\s*20\d\d\s*(?:[-—~～至]\s*)?)+/u, '')
    .replace(/\(([^()]*)\)/gu, (m, inner) => (/^[一二三四五六七八九十]+$/u.test(inner.trim()) ? `(${inner.trim()})` : ''))
    .replace(/\s+/gu, ' ').trim()
  if (clean && !/^(?:source|paper)$/iu.test(clean)) return `${yearOf} ${clean}`.trim()
  return `${yearOf} ${id}`.trim()
}

// 给中文写英文（Fable 验收 12-10）：段落切句来的译文，只在目标词是名词/动词（短语词条也算）、且译文里能找到该词条
// 某个名词/动词义项释义的关键词时才出题；学生要能从中文推出这个词。宁可少出。
export function zhKeywordOk(entry, zh) {
  if (!entry || !zh) return false
  const senses = (entry.senses ?? []).filter(s => entry.kind === 'phrase' || /^(?:n|v|vt|vi)\b/u.test(String(s.pos ?? '')))
  for (const sense of senses) {
    const parts = String(sense.glossZh ?? '').replace(/[（(][^）)]*[）)]/gu, '').split(/[；;，,、/]/u)
    for (const part of parts) {
      const key = part.replace(/……|…|某人|某事|某物|某处/gu, '').replace(/[^\p{Script=Han}]/gu, '')
      if (Array.from(key).length >= 2 && zh.includes(key)) return true
    }
  }
  return false
}

// 话题配套排序（Fable 验收 12-10）：对照表里的第一个标签是主标签；先看是否命中主标签，再看命中几个、真题优先、年份新、超进度词少。
// 命中不了主标签的只能当备选（role alt）。
export function rankTopicPicks(rows, labels) {
  const primary = labels[0]
  const wanted = new Set(labels)
  const keyed = rows.map(r => ({ ...r, hitsPrimary: r.labels.includes(primary), overlap: r.labels.filter(l => wanted.has(l)).length }))
  keyed.sort((a, b) => (b.hitsPrimary - a.hitsPrimary) || b.overlap - a.overlap || ((b.tier === 'gaokao') - (a.tier === 'gaokao'))
    || (b.year ?? 0) - (a.year ?? 0) || (a.beyondWords ?? 0) - (b.beyondWords ?? 0))
  return keyed.map(({ overlap, ...r }, i) => ({ ...r, role: i === 0 && r.hitsPrimary ? 'main' : 'alt' }))
}

// 加注：模型在预制时给的释义要不要套上。返回新的注、null（模型判为专名，不注）或 undefined（没给或不合格，留原注）。
// 门槛：带汉字、不超过 12 个字。build.mjs 和 apply-glosses.mjs 共用。
export function glossDecision(done, note) {
  if (done?.glossZh && /\p{Script=Han}/u.test(done.glossZh) && Array.from(done.glossZh).length <= 12) {
    return { ...note, glossZh: done.glossZh, senseId: done.senseId ?? null, source: done.senseId ? 'model-sense' : 'model' }
  }
  if (done && done.glossZh === null) return null
  return undefined
}

// ---------- 词条信息 ----------

export function senseGloss(data, entryId, senseId) {
  const entry = data.entries.get(entryId)
  if (!entry) return null
  const sense = entry.senses?.find(s => s.senseId === senseId) ?? entry.senses?.[0]
  return sense ? { senseId: sense.senseId, pos: sense.pos ?? null, glossZh: sense.glossZh ?? null } : null
}

// 加注用：这个词在这句里的义项释义。词条词用索引里判过的义项，没判过用第一义项；不在出现索引里的词先找同形词条，
// 再找 ECDICT 超纲词条（x:）。来源写进 source，验收时可以只抽 first-sense / ecdict 的看。
export function noteFor(data, token, senseId = null) {
  const fromEntry = (entry, how) => {
    const sense = entry?.senses?.find(s => s.senseId === senseId) ?? entry?.senses?.[0]
    return sense?.glossZh ? { glossZh: shortGloss(sense.glossZh), pos: sense.pos ?? null, entryId: entry.entryId,
      source: senseId && sense.senseId === senseId ? 'sense' : how } : null
  }
  if (token.kind !== 'stray') {
    const found = fromEntry(data.entries.get(token.entryIds?.[0]), 'first-sense')
    if (found) return found
  }
  const fold = token.fold ?? token.surface.toLowerCase()
  const inflected = data.classify(fold)
  const ids = [`w:${fold}`, inflected.kind === 'inflection' || inflected.kind === 'contraction' ? inflected.base : null,
    inflected.kind === 'offList' && inflected.lemma ? `w:${inflected.lemma}` : null].filter(Boolean)
  for (const id of ids) {
    const found = fromEntry(data.entries.get(id), 'first-sense')
    if (found) return found
  }
  for (const id of [`x:${fold}`, inflected.lemma ? `x:${inflected.lemma}` : null, token.lemma ? `x:${token.lemma}` : null].filter(Boolean)) {
    const gloss = data.extra[id]?.glosses?.[0]
    if (gloss) return { glossZh: shortGloss(gloss.zh), pos: gloss.pos ?? null, entryId: id, source: 'ecdict' }
  }
  return { glossZh: null, source: 'missing' }
}
const shortGloss = text => String(text).split(/[；;，,]/u)[0].replace(/（[^）]*）/gu, '').trim()

export function frequencyOf(data, entryId) {
  const entry = data.entries.get(entryId)
  if (!entry) return null
  const senses = (entry.senses ?? []).map(s => ({ senseId: s.senseId, pos: s.pos ?? null, glossZh: s.glossZh ?? null,
    gaokao: s.counts?.gaokao ?? 0, mock: s.counts?.mock ?? 0 }))
  const assigned = senses.reduce((sum, s) => sum + s.gaokao, 0)
  for (const s of senses) s.share = assigned ? Math.round((s.gaokao / assigned) * 100) / 100 : null
  const top = [...senses].sort((a, b) => b.gaokao - a.gaokao)[0]
  return { gaokao: entry.counts?.gaokao ?? 0, mock: entry.counts?.mock ?? 0, senses,
    topSenseId: top?.gaokao ? top.senseId : senses[0]?.senseId ?? null,
    polysemous: Boolean(top && assigned >= 4 && top.share < 0.5) }
}

// ---------- 句子标点规范化（一键出纸验收 12-10 第 4 条：包里做，出纸不另做） ----------

const isWordCp = c => /[\p{L}\p{N}]/u.test(c ?? '')
// 引号统一成弯引号：前面是句首、空白或开括号/破折号的算开引号，其余算闭引号（撇号也是 ’）。
// 原卷自带的中文括号注统一成高考样式「word (中文)」：半角括号、括号前一个空格，括号后接词时空一格。
// 返回新文本和偏移映射 map（旧码点下标 → 新码点下标，含末尾），用来重算 target/notes/hints 的 start/end。
export function normalizePunctuation(text) {
  // 读后续写段首给定句的「Paragraph 1:」前缀去掉（12-10 Fable）。
  const prefix = /^(?:Paragraph|Para\.?)\s*\d+\s*[:：]\s*/iu.exec(text)
  const skip = prefix ? Array.from(prefix[0]).length : 0
  const cps = Array.from(text)
  const gloss = /[ \t　]*[（(][ \t　]*([^（）()]*\p{Script=Han}[^（）()]*?)[ \t　]*[）)][ \t　]*/gu
  const spans = []
  for (const m of text.matchAll(gloss)) {
    const start = Array.from(text.slice(0, m.index)).length
    spans.push({ start, end: start + Array.from(m[0]).length, inner: Array.from(m[1]) })
  }
  const out = []
  const map = new Array(cps.length + 1)
  let i = 0
  for (; i < skip; i++) map[i] = 0
  while (i < cps.length) {
    const span = spans.find(s => s.start === i)
    if (span) {
      for (let j = span.start; j < span.end; j++) map[j] = out.length
      if (out.length && !/\s/u.test(out.at(-1))) out.push(' ')
      out.push('(', ...span.inner, ')')
      if (isWordCp(cps[span.end]) || /["“‘']/u.test(cps[span.end] ?? '')) out.push(' ')
      i = span.end
      continue
    }
    map[i] = out.length
    const c = cps[i]
    if (c === '"' || c === '“' || c === '”' || c === "'" || c === '‘' || c === '’') {
      const prev = out.at(-1)
      const opening = prev === undefined || /[\s([{—–\-]/u.test(prev)
      const dbl = c === '"' || c === '“' || c === '”'
      out.push(dbl ? (opening ? '“' : '”') : (opening && isWordCp(cps[i + 1]) && c !== '’' ? '‘' : '’'))
    } else out.push(c)
    i++
  }
  map[cps.length] = out.length
  return { text: out.join(''), map }
}

// 对一个带句子的对象（contexts[] 或 exercises.*[] 里的一项）就地规范化，并重算偏移。
export function normalizeCarrier(c) {
  if (typeof c?.text !== 'string') return false
  const { text, map } = normalizePunctuation(c.text)
  const changed = text !== c.text
  const cps = Array.from(text)
  // 偏移按映射重算；surface 取规范化后文本里的原样片段（teen's → teen’s），已规范化过的包再跑也会补齐。
  const fix = o => {
    if (!o || !Number.isInteger(o.start) || !Number.isInteger(o.end)) return
    if (changed) { o.start = map[o.start]; o.end = map[o.end] }
    if (typeof o.surface === 'string') o.surface = cps.slice(o.start, o.end).join('')
  }
  c.text = text
  fix(c.target)
  for (const n of c.notes ?? []) fix(n)
  for (const h of c.hints ?? []) fix(h)
  if (Array.isArray(c.glossedInSource)) c.glossedInSource = c.glossedInSource.map(g => typeof g === 'string' ? g.replace(/'/g, '’') : g)
  if (c.original?.text) c.original.text = normalizePunctuation(c.original.text).text
  return changed
}

// ---------- 完整句筛选（一键出纸验收 12-10 第 7 条） ----------

const AUX = new Set(['am', 'is', 'are', 'was', 'were', 'has', 'have', 'had', 'do', 'does', 'did', 'will', 'would', 'can', 'could', 'shall', 'should', 'may', 'might', 'must', "'s", "'re", "'m", "'ve", "'d", "'ll", 'isn’t', 'aren’t', 'wasn’t', 'weren’t', 'don’t', 'doesn’t', 'didn’t', 'won’t', 'can’t', 'couldn’t', 'shouldn’t', 'wouldn’t', 'hasn’t', 'haven’t', 'hadn’t', "isn't", "aren't", "wasn't", "weren't", "don't", "doesn't", "didn't", "won't", "can't", "couldn't", "shouldn't", "wouldn't", "hasn't", "haven't", "hadn't"])
const DET = new Set(['a', 'an', 'the', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'some', 'any', 'no', 'every', 'each'])
const SUBJ = new Set(['i', 'you', 'we', 'they', 'he', 'she', 'it', 'there', 'who', 'which', 'that', 'people', 'everyone', 'someone', 'nobody'])
let verbForms = null
function verbFormsOf(data) {
  if (verbForms) return verbForms
  verbForms = { finite: new Set(), base: new Set() }
  for (const e of data.entries.values()) {
    if (!(e.senses ?? []).some(s => /^(?:v|vt|vi)\b/u.test(String(s.pos ?? '')))) continue
    if (e.kind !== 'phrase' && /^[a-z]+$/u.test(e.headword)) verbForms.base.add(e.headword)
    for (const f of e.forms ?? []) {
      const tags = f.tags ?? []
      if (tags.includes('past') && !tags.includes('participle')) verbForms.finite.add(String(f.form).toLowerCase())
      if (tags.includes('third-person') || (tags.includes('past') && tags.includes('participle'))) verbForms.finite.add(String(f.form).toLowerCase())
    }
  }
  return verbForms
}
// 不成句的片段返回原因：冒号后是清单（钱数、数字、分号并列）、没有限定动词（标题、广告信息条、分号并列的名词短语）。
// 限定动词的判断是启发式：助动词/情态词/缩写；过去式或三单（前面不是限定词）；主语代词、复数名词或副词后面的动词原形；句首原形（祈使句）。
const ADV = new Set(['also', 'never', 'always', 'often', 'usually', 'then', 'just', 'still', 'even', 'only', 'really', 'sometimes', 'not', 'soon', 'all', 'both'])
export function fragmentReason(text, data) {
  const words = Array.from(text.matchAll(/[\p{L}\p{N}’'-]+/gu), m => m[0])
  if (/(?<!\d)[:：]\s*(?:[£$€¥]|\d)/u.test(text) || (/(?<!\d)[:：](?!\d)/u.test(text) && /;/u.test(text))) return 'colon-list'
  const lower = words.map(w => w.toLowerCase())
  const { finite, base } = verbFormsOf(data)
  const hasFinite = lower.some((w, i) => {
    const prev = lower[i - 1]
    if (AUX.has(w) || /(?:’|')(?:s|re|m|ve|d|ll)$|n(?:’|')t$/u.test(w)) return true
    if (finite.has(w)) return i > 0 && !DET.has(prev)
    if (!base.has(w)) return false
    if (i === 0) return true // 祈使句
    return SUBJ.has(prev) || ADV.has(prev) || /ly$/u.test(prev) || (/[^s]s$/u.test(prev) && !base.has(prev.replace(/s$/u, '')))
  })
  if (!hasFinite) {
    const content = words.slice(1).filter(w => w.length > 3)
    if (content.length >= 3 && content.filter(w => /^\p{Lu}/u.test(w)).length / content.length >= 0.6) return 'title-case'
    return /;/u.test(text) ? 'semicolon-list' : 'no-finite-verb'
  }
  return null
}

// ---------- 短语命中只归短语（12-10 Fable：advance 的 A 句是 in advance） ----------

let phraseList = null
// 词典里的固定短语（不含 sth/sb/… 占位），按其中每个词建索引。
function phrasesOf(data) {
  if (phraseList) return phraseList
  phraseList = new Map()
  for (const e of data.entries.values()) {
    if (e.kind !== 'phrase' || /sth|sb|…|\.\.\.|\//u.test(e.headword)) continue
    const toks = e.headword.toLowerCase().split(/\s+/u)
    if (toks.length < 2) continue
    for (const t of new Set(toks)) { if (!phraseList.has(t)) phraseList.set(t, []); phraseList.get(t).push({ entryId: e.entryId, headword: e.headword.toLowerCase() }) }
  }
  return phraseList
}
// 目标词（单词词条）在句中正好落在某个固定短语里，返回该短语；短语本身是目标时不算。
export function coveringPhrase(text, target, data, targetEntryId) {
  if (!target || !Number.isInteger(target.start)) return null
  const cps = Array.from(text.toLowerCase())
  const surface = cps.slice(target.start, target.end).join('')
  for (const p of phrasesOf(data).get(surface) ?? []) {
    if (p.entryId === targetEntryId) continue
    const hp = Array.from(p.headword)
    for (let s = Math.max(0, target.end - hp.length); s <= target.start; s++) {
      if (cps.slice(s, s + hp.length).join('') !== p.headword) continue
      const before = cps[s - 1], after = cps[s + hp.length]
      if ((before === undefined || !/\p{L}/u.test(before)) && (after === undefined || !/\p{L}/u.test(after))) return p
    }
  }
  return null
}
