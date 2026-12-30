import { indexSentences } from '../../shared/paper-selection/indexSentences.mjs'
import { hashPhraseBlock, indexPhraseOccurrence, locatePhraseOccurrence,
  isNounPossessive, normalizePhraseText } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { nounPossessiveBase } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { occurrenceWord } from '../../shared/paper-dictionary/abbreviations.mjs'
import { spelledForms, withoutAccents } from '../../shared/paper-dictionary/spelledForms.mjs'
import { KNOWN_TIERS } from '../../shared/paper-dictionary/strayWord.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { inlineText } from '../agent-api/agentPassage.mjs'
import { MAX_COORDINATED, MAX_LONG_OBJECT, MAX_MODIFIERS, contextFits, coordinatedObject, endsInParticle, hasMiddleObject, hasMiddleSlot, isAdverb, isModifierSlot, isObjectSlot, longObject, measureLengths, modifiersFit, objectFits, pronounFits, pronounLength, quantityOf, takesPronoun, clauseSubject, phraseSlotForms, verbFits, verbHere, nounHere, placeOnly, timeAfter } from './phraseSlots.mjs'
import { isPartsOnlyForm, isStandardSearchForm } from './store.mjs'

const foldText = text => normalizePhraseText(text).text.toLowerCase().replace(/^([ap])\.\s*m\.?$/u, '$1.m.')
// Matching folds the same few words again and again (it was 40% of a rebuild's matching, BUB-788), so short ones are
// kept; the map starts over when full. V8 copies strings this short, a longer key could keep its whole text in memory.
const FOLD_KEPT = 50_000
const FOLD_KEPT_LENGTH = 12
const foldedTexts = new Map()
export const fold = text => {
  if (typeof text !== 'string' || text.length > FOLD_KEPT_LENGTH) return foldText(text)
  let folded = foldedTexts.get(text)
  if (folded === undefined) {
    folded = foldText(text)
    if (foldedTexts.size >= FOLD_KEPT) foldedTexts.clear()
    foldedTexts.set(text, folded)
  }
  return folded
}
export const tokens = text => [...text.matchAll(/[ap]\.\s*m\.?(?!\.?[\p{L}\p{M}\p{N}])|\p{L}[\p{L}\p{M}\p{N}]*(?:['‘’-][\p{L}\p{M}\p{N}]+)*(?:['’](?<=s['’]))?|\p{N}+|[^\s]/giu)]
const slotWord = /^[\p{Script=Latin}\d][\p{Script=Latin}\p{M}\d'-]*$/u
const pronounPossessive = /^(?:my|your|his|her|its|our|their|one's)$/u
const empty = /\b(?:grammar-fill)\b/u
const gap = /__+[\s\d]*__+|_{3,}|_{2,}\s*\d+\s*_{2,}/u
// 语法填空含空的句子（规则 gap-tokens-2，规划 12-19）：以前整句不建行（真题七成的句子因此没进索引，Owner 12-19
// 报 underdeveloped 真题 0 次）。现在空（连同前面的题号「57.」）和括号提示词「(be)」「（absorb）」各换成一个断点，
// 其余词照常匹配，偏移仍按原文；断点不是词，短语和 sb/sth 空位都不跨过它。只管语法填空：完形、七选五的空
// 本来就不是词，照旧。改这里的行为要升 GRAMMAR_FILL_GAP_RULE（服务端只重建含语法填空题组的卷）。
export const GRAMMAR_FILL_GAP_RULE = 'gap-tokens-2'
const gapSpan = /(?:\d+\s*\.?\s*)?(?:__+[\s\d]*__+|_{3,}|_{2,}\s*\d+\s*_{2,})/gu
const hintSpan = /[(（]\s*[a-z][a-z' -]*\s*[)）]/gu
const GAP_BREAK = '\u0000'
// items 的 start/end 是块内偏移，text 从块内 origin 开始。落在空或提示词里的词合成一个断点。
function breakAtGaps(items, text, origin) {
  const ranges = [...text.matchAll(gapSpan), ...text.matchAll(hintSpan)]
    .map(m => [origin + m.index, origin + m.index + m[0].length])
  const inGap = item => ranges.some(([a, b]) => item.start >= a && item.end <= b)
  const out = []
  for (const item of items) {
    if (!inGap(item)) out.push(item)
    else if (out.at(-1)?.word === GAP_BREAK) out.at(-1).end = item.end
    else out.push({ word: GAP_BREAK, start: item.start, end: item.end })
  }
  return out
}
// __63__ (carry) out（BUB-724）：提示的动词就印在空后面，后面的小品词跟着它，合起来是 carry out。只给「动词＋小品词」短语看：断点换成
// 提示词，括号不连进高亮（afterGloss 起断开的另一段）。空填什么形式不管，提示词也不另成一行。
const hintWord = /^\s*[(（]\s*([a-z]+)\s*[)）]/u
function hintsAsVerbs(items, text, origin) {
  const hints = new Map([...text.matchAll(gapSpan)].flatMap(gap => {
    const hint = text.slice(gap.index + gap[0].length).match(hintWord)
    if (!hint) return []
    const end = gap.index + gap[0].length + hint[0].length
    const start = gap.index + gap[0].length + hint[0].indexOf(hint[1])
    return [[origin + end, { word: hint[1], start: origin + start, end: origin + start + hint[1].length, hint: true }]]
  }))
  return hints.size ? items.map((item, i) => (item.word === GAP_BREAK && hints.get(item.end))
    || (items[i - 1]?.word === GAP_BREAK && hints.has(items[i - 1].end) ? { ...item, afterGloss: true } : item)) : items
}

// ambiguous: keep every candidate of a form shared by several entries (flagged) instead of
// dropping the occurrence. strays: also return letter tokens that no word entry knows.
// sharedForms (ambiguous mode only): forms listed in otter-data/shared-forms.json give every listed entry as a
// candidate instead of letting the entry with that exact headword take the occurrence. A form listed with one entry goes
// to that entry alone (dropping → drop: the noun entry only answers for droppings).
// 单词只收课标词条（lists 含 3000/3100）和教材黑体词条（textbookLists，如人教版 2019 的 beg、framework）；
// 课标只收了派生词的词根（curriculumRoot，contribute ← contribution，BUB-518 升词条，Owner 12-16 批）也进索引。
// 其余单词词条（ECDICT 超纲词等）只供查词，不进出现索引。
// otter.sqlite entry.lists_json 里代表 curriculumRoot 的标记（见 otterIndex storedListsOf、frequency.levelOf）。
export const CURRICULUM_ROOT_LIST = 'curriculum-root'
// 由课标词派生、合成的常用词升的词条（BUB-518，Owner 12-17 批「先补常见的 1,445 个」）：indexTier 有值就进索引。
// derived 派生（careful → carefully）、compound 合成（wildlife）、opaque 拆了看不出意思（participant）。
// 三档都算已知（规划线程 12-17 定）；otter.sqlite entry.lists_json 里存 CURRICULUM_DERIVED_LIST（看板分档用）。
// offSyllabus：超纲词升的词条（BUB-596 Owner 12-22「所有的词都能查」），进索引但不算已知（strayWord.mjs KNOWN_TIERS）。
export const INDEX_TIERS = [...KNOWN_TIERS, 'offSyllabus']
export const CURRICULUM_DERIVED_LIST = 'curriculum-derived'
export const indexedWordEntry = entry => entry.lists?.some(list => list === '3000' || list === '3100')
  || Boolean(entry.textbookLists?.length)
  || entry.curriculumRoot === true
  || INDEX_TIERS.includes(entry.indexTier)

// 短语 pattern 首词的动词变形：「shake {one's} head」也匹配 shook his head、caught her eye。变形只取词条表里同拼写单词
// 词条的标准动词形态（标签含 past / participle / third-person），不自己造规则；首词不是动词（so、out、in）就没有展开。
// 展开两种 pattern.alternatives：带 one's 空位的，和中间夹 sb/sth 宾语的（woke their mother up，BUB-509）。后一种要过
// phraseSlots.mjs 的护栏：12-14 不加护栏全展开，抽 50 处有 15 处误配（tears spilling down → tear down、空位吞词）。没有空位的
// 不展开（all sorts of → sort of、seen you → see you）；forms 不展开（本来就是写死的连续形态）。展开的形态进 matchKeysFor 的指纹和词集。
// 词条另有两个标记，只加给核过的词条（不标就和以前一样）：pattern.inflects 没有空位的动词短语也展开动词变形（shook off、
// got along with），oneself 同时换成各人称（enjoyed ourselves）；pattern.modifiers 动词和固定名词之间可以夹修饰词（phraseSlots.mjs）。
// be 的 am、is、are 不在 w:be 的词形里（查词时归到 be），短语变形要补上。
const BE_PRESENT = ['am', 'is', 'are']
const INFLECTION_TAGS = ['past', 'participle', 'third-person']
export function verbFormsOf(entries) {
  const forms = new Map()
  for (const entry of entries.values()) {
    if (entry.kind === 'phrase' || !entry.headword) continue
    const head = fold(entry.headword)
    for (const { form, tags = [] } of entry.forms ?? []) {
      if (!isStandardSearchForm(tags) || !tags.some(tag => INFLECTION_TAGS.includes(tag))) continue
      const folded = fold(form)
      if (folded === head || tokens(folded).length !== 1 || !/^\p{L}/u.test(folded)) continue
      if (!forms.has(head)) forms.set(head, new Set())
      forms.get(head).add(folded)
    }
  }
  for (const form of forms.has('be') ? BE_PRESENT : []) forms.get('be').add(form)
  forms.get('have')?.add('has') // w:have 的词形里没有 has（He has yet to finish）
  return new Map([...forms].map(([head, set]) => [head, [...set].sort()]))
}

// 名词复数（decision → decisions），只认规则写法：动词过去式也带 plural 标签，不能按标签取。
export function nounPluralsOf(entries) {
  const plurals = new Map()
  for (const entry of entries.values()) {
    if (entry.kind === 'phrase' || !entry.headword) continue
    const head = fold(entry.headword)
    const regular = new Set([`${head}s`, `${head}es`, `${head.slice(0, -1)}ies`])
    const found = [...new Set((entry.forms ?? []).map(({ form }) => fold(form)).filter(form => regular.has(form)))].sort()
    if (found.length) plurals.set(head, found)
  }
  return plurals
}

const isOnes = token => token?.slot === "one's"

// 以 be、had、would 开头的短语：缩写（I'm able to、we'd better、he's supposed to）连着代词是一个词，倒装（are we supposed to、
// would you rather）中间隔着主语（BUB-600）。缩写只认代词的，the man's able to 这类和所有格分不开。
const CONTRACTED = { be: ["i'm", "you're", "he's", "she's", "it's", "we're", "they're", "that's", "there's", "who's", "what's"],
  had: ["i'd", "you'd", "he'd", "she'd", "it'd", "we'd", "they'd"] }
CONTRACTED.would = CONTRACTED.had
const FINITE_BE = ['am', 'is', 'are', 'was', 'were']
// aren't you supposed to、weren't able to（BUB-715）。
const NEGATED_BE = ["isn't", "aren't", "wasn't", "weren't"]
const INVERTED = { be: FINITE_BE, would: ['would'], had: [] }
const SUBJECT_PRONOUNS = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'this', 'that', 'these', 'those', 'there', 'people', 'everyone', 'anyone'])

// 一个短语的全部匹配 pattern（原有的 + 首词变形展开的），和 locatePhraseOccurrence 核对用的补充形态（展开后的固定词，
// 空位 one's 照写）。expanded 只列展开出来的那些，指纹用。
// 原 pattern 带 one's 的也列进 checkForms：词条 forms 常漏掉 one's（put one's stamp on sth 的 form 是 put stamp on），核对时会全被丢。
const ONESELF = ['myself', 'yourself', 'himself', 'herself', 'itself', 'ourselves', 'yourselves', 'themselves']

// play {modifiers} role：由 tokens 展开，动词取全部变形；带 a/an/the 的名词也认复数（made better decisions、make mistakes）。
function* modifierPatterns({ tokens: [verb, ...rest], modifiers, swaps }, verbForms, nounPlurals) {
  const at = rest.indexOf(modifiers)
  if (at < 0) return
  const article = at > 0 ? rest[0] : swaps ? 'any' : null
  for (const form of [verb, ...verbForms.get(fold(verb)) ?? []]) {
    yield [form, { slot: 'modifiers', article }, ...rest.slice(at)]
    if (article === null) continue
    for (const plural of nounPlurals.get(fold(modifiers)) ?? []) {
      yield [form, { slot: 'modifiers', article, plural: true }, plural, ...rest.slice(at + 1)]
      yield [form, plural, ...rest.slice(at + 1)]
    }
  }
}

// 一个意思、几个可换的词（BUB-568）：put emphasis on 的 put 换 place / lay，emphasis 换 importance。pattern.swaps 按 tokens 里的词列出
// 能换成什么，这里给出全部组合（第一个是原样）。
export function swappedTokens({ tokens, swaps = {} }) {
  return tokens.reduce((all, token) => all.flatMap(head => [token, ...swaps[token] ?? []].map(word => [...head, word])), [[]])
}

export function phrasePatternsOf(entry, verbForms, formsOf, nounPlurals) {
  const base = [...entry.pattern?.alternatives ?? [], ...formsOf(entry).map(text =>
    tokens(fold(text)).map(([token]) => token === "one's" ? { slot: token } : token))]
  const seen = new Set(base.map(pattern => JSON.stringify(pattern)))
  const expanded = []
  const push = pattern => {
    const key = JSON.stringify(pattern)
    if (!seen.has(key)) expanded.push(pattern)
    seen.add(key)
  }
  // 能夹宾语的「动词 + 小品词」，连着写的也展开变形（being kicked out）。
  const splits = entry.pattern?.separable && entry.pattern.alternatives.some(pattern => pattern.length === 3 && hasMiddleObject(pattern))
  for (const pattern of entry.pattern?.alternatives ?? []) {
    if (typeof pattern[0] !== 'string' || !(pattern.some(isOnes) || hasMiddleSlot(pattern) || entry.pattern.inflects || (splits && pattern.length === 2))) continue
    // single、fade 没有动词词形（只收了形容词，或者没有词条）时，用这个短语自己列出的写法：singled out → singled me out。
    const own = splits && pattern.length > 2 ? entry.pattern.alternatives.filter(other => other.length === pattern.length - 1 && typeof other[0] === 'string'
      && other[0] !== pattern[0] && other.at(-1) === pattern.at(-1)).map(([first]) => first) : []
    const verbs = verbForms.get(fold(pattern[0])) ?? own
    if (entry.pattern.inflects && pattern.includes('oneself')) {
      for (const verb of [pattern[0], ...verbs]) for (const self of ONESELF) {
        push([verb, ...pattern.slice(1).map(token => token === 'oneself' ? self : token)])
      }
    } else for (const form of verbs) push([form, ...pattern.slice(1)])
  }
  // make up our minds、make up his own mind：one's 后面的名词跟着变复数，前面可以加 own（BUB-600）。on one's own 本身不算。
  for (const pattern of [...entry.pattern?.alternatives ?? [], ...expanded]) {
    const at = pattern.findIndex(isOnes)
    if (at < 0 || typeof pattern[at + 1] !== 'string' || pattern[at + 1] === 'own') continue
    for (const noun of [pattern[at + 1], ...nounPlurals.get(fold(pattern[at + 1])) ?? []]) {
      const rest = [noun, ...pattern.slice(at + 2)]
      push([...pattern.slice(0, at + 1), ...rest])
      push([...pattern.slice(0, at + 1), 'own', ...rest])
    }
  }
  // is also home to、are now used to：be 和后面的词之间可以有一个副词。词条的 forms 本来就有不带 be 的写法（going to）时不用，
  // is not going to 还是只盖 going to。
  const plain = new Set(formsOf(entry).map(fold))
  if (entry.pattern?.inflects) for (const pattern of entry.pattern.alternatives) {
    if (pattern[0] === 'be' && pattern.length > 1 && !plain.has(pattern.slice(1).join(' '))) for (const form of ['be', ...verbForms.get('be') ?? []]) push([form, { slot: 'adverb' }, ...pattern.slice(1)])
  }
  const opener = entry.pattern?.tokens?.[0]
  const phraseText = pattern => pattern.filter(token => typeof token === 'string' || isOnes(token)).map(token => typeof token === 'string' ? token : "one's").join(' ')
  const bare = new Set([...plain, ...(entry.pattern?.alternatives ?? []).map(phraseText)])
  // 列了不带 be 的写法就不展开缩写；两种都要的（wasn't used to、people not used to it）标 pattern.contracted，长的那种赢（BUB-716）。
  if (Object.hasOwn(CONTRACTED, opener)) for (const pattern of entry.pattern.alternatives) {
    if (pattern[0] !== opener || pattern.length === 1 || (opener === 'be' && !entry.pattern.contracted && bare.has(phraseText(pattern.slice(1))))) continue
    for (const word of [...CONTRACTED[opener], ...opener === 'be' ? NEGATED_BE : []]) push([word, ...pattern.slice(1)])
    // You're not supposed to、I'm still able to：缩写后面也可以有一个副词。
    if (opener === 'be' && entry.pattern.inflects) for (const word of [...CONTRACTED.be, ...NEGATED_BE]) push([word, { slot: 'adverb' }, ...pattern.slice(1)])
    // be to 只剩一个 to，倒装认不出来（was there to help、are the requirements to be）。
    if (pattern[1] !== 'to') for (const word of [...INVERTED[opener], ...opener === 'be' ? NEGATED_BE : []]) push([word, { slot: 'subject' }, ...pattern.slice(1)])
  }
  // check you in、hurry her up：没登记宾语空位的「动词＋小品词」，中间可以是一个宾格代词。
  if (!entry.pattern?.registeredOnly && !entry.pattern?.noObject && !(entry.pattern?.alternatives ?? []).some(hasMiddleSlot)) for (const pattern of entry.pattern?.alternatives ?? []) {
    // right away 的 right 虽然也能当动词，词条自己没有别的动词写法，不算。
    if (!takesPronoun(pattern) || !verbForms.has(fold(opener)) || !(entry.pattern.inflects || entry.pattern.alternatives.some(other => verbForms.get(fold(opener)).includes(other[0])))) continue
    for (const verb of [opener, ...verbForms.get(fold(opener))]) push([verb, { slot: 'pronoun' }, pattern[1]])
  }
  if (entry.pattern?.swaps) for (const words of swappedTokens(entry.pattern)) {
    for (const verb of [words[0], ...verbForms.get(fold(words[0])) ?? []]) push([verb, ...words.slice(1)])
    const modifiers = words[entry.pattern.tokens.indexOf(entry.pattern.modifiers)]
    for (const pattern of modifierPatterns({ tokens: words, modifiers, swaps: entry.pattern.swaps }, verbForms, nounPlurals)) push(pattern)
  } else if (entry.pattern?.modifiers) for (const pattern of modifierPatterns(entry.pattern, verbForms, nounPlurals)) push(pattern)
  // 核对时认 alternatives 里的全部写法（pulls over、held on，BUB-600）。以前只认登记在 forms 里的，没登记的配上了也被丢掉。
  // pattern.registeredOnly（写明原因）的词条照旧只认登记过的：放开后多半是误配，又没有能分开的前后文。
  const checked = [...(entry.pattern?.alternatives ?? []).filter(pattern => !entry.pattern.registeredOnly || pattern.some(isOnes)), ...expanded]
  const checkForms = checked.map(phraseText)
    // 以前核对不过、现在才认的写法；首词兼名词的要过 verbHere。
  const known = new Set([entry.headword, ...entry.variants, ...entry.forms.map(({ form }) => form)].map(fold))
  const [head] = entry.pattern?.tokens ?? []
  const opened = nounPlurals.has(fold(String(head))) && verbForms.has(fold(String(head))) && !entry.pattern.registeredOnly
    ? [...entry.pattern.alternatives, ...splits && !entry.pattern.inflects ? expanded : []].filter(pattern => pattern.length > 1 && pattern.every(token => typeof token === 'string') && !known.has(fold(phraseText(pattern)))) : []
  return { patterns: [...base, ...expanded], expanded, checkForms, opened }
}

// 核对定位用的词条：locatePhraseOccurrence 只认词条 forms 里的写法，展开出来的（plays a key role、shook his head）要补进去。
const withCheckForms = (entry, checkForms) => checkForms.length
  ? { ...entry, forms: [...entry.forms, ...checkForms.map(form => ({ form, tags: [] }))] } : entry
const formsForMatching = entry => [entry.headword, ...entry.variants,
  ...entry.forms.filter(({ tags }) => isStandardSearchForm(tags) && !isPartsOnlyForm(tags)).map(({ form }) => form)]

// 匹配器以外的地方（dict-update）核对匹配器给出的短语行时用它取词条，不要直接用原词条。
export function phraseChecker(entries) {
  const verbForms = verbFormsOf(entries)
  const nounPlurals = nounPluralsOf(entries)
  // 并进来、写法照旧认的旧词条（redirectMatch）记在保留词条名下，核对时也认它们的写法。
  const merged = Map.groupBy([...entries.values()].filter(entry => entry.redirectMatch), entry => entry.redirectTo)
  const checked = entry => withCheckForms(entry, phrasePatternsOf(entry, verbForms, formsForMatching, nounPlurals).checkForms)
  return entry => entry.kind !== 'phrase' ? entry
    : withCheckForms(checked(entry), (merged.get(entry.entryId) ?? []).flatMap(old => {
      const { headword, variants, forms } = checked(old)
      return [headword, ...variants, ...forms.map(({ form }) => form)]
    }))
}

export function matcher(entries, options) {
  const steps = matcherSteps(entries, options)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

// 按写法和前后文直接归词条的词形（shared-forms.json 的 pointed，BUB-608）：同样的字母，写法或紧挨着的字不同就是另一个词
// （LED 和 led、No. 5 和 no、Sun 11.00 和 sun、a saw 和 he saw）。surfaces 区分大小写；when 是一串正则，看原文里
// 这个词前后各 24 个字符、词本身换成 ¶，满足任意一条才算，不写就只看写法。句子会在「Jan. 」后面断开，所以看原文不看句内的词。
export const POINTED_REACH = 24
export function compilePointedForms(rows, entries) {
  const table = new Map()
  for (const { entry: id, surfaces, when } of rows) {
    const entry = entries.get(id)
    if (!entry || entry.redirectTo) continue
    const tests = when?.map(source => new RegExp(source, 'u')) ?? null
    for (const surface of surfaces) (table.get(surface) ?? table.set(surface, []).get(surface)).push({ entry, tests })
  }
  return table
}
// 整个写法没登记、又是名词所有格（the LED's light）时按去尾后的写法认；end 是认出来的那个词的结尾，词尾不算进这一处。
function pointedEntry(table, raw, item) {
  const surface = raw.slice(item.start, item.end)
  const word = table.has(surface) ? surface : nounPossessiveBase(surface)
  const rules = word === null ? null : table.get(word)
  if (!rules) return null
  const end = item.start + word.length
  const around = `${raw.slice(Math.max(0, item.start - POINTED_REACH), item.start)}¶${raw.slice(end, end + POINTED_REACH)}`
  const rule = rules.find(({ tests }) => !tests || tests.some(test => test.test(around)))
  return rule ? { entry: rule.entry, cut: item.end - end } : null
}

// The same, yielding every 250 entries while it builds the form indexes, so the server can build it a few
// milliseconds at a time.
export function* matcherSteps(entries, { ambiguous = false, strays = false, sharedForms = {}, pointedForms = [] } = {}) {
  const pointed = compilePointedForms(pointedForms, entries)
  const wordIndex = new Map()
  const spelled = []
  const phraseIndex = new Map()
  const formsOf = formsForMatching
  let built = 0
  const verbForms = verbFormsOf(entries)
  const nounPlurals = nounPluralsOf(entries)
  const allVerbForms = new Set([...verbForms.values()].flat())
  const slotForms = phraseSlotForms(entries, fold, indexedWordEntry)
  // 词条标 pattern.plain 的那几类不查（a focus on 还是这个短语，见 contract.md §4）。
  // 括号里的提示词是动词，不查名词那一类（The hall __57__ (turn) into）。
  const plainWords = ({ pattern: { plain = [], tokens: [verb] } }, items, fixed) => (!plain.includes('noun') && !items[fixed[0]].hint && nounHere(items, fixed, slotForms))
    || (!plain.includes('time') && timeAfter(items, fixed)) || (!plain.includes('place') && placeOnly(fold(verb), items, fixed, slotForms))
  const coordinated = words => coordinatedObject(words, slotForms)
  coordinated.long = words => longObject(words, slotForms)
  yield
  for (const entry of entries.values()) {
    if (++built % 250 === 0) yield
    // Merged into another entry (otter-data/entry-redirects.json): it makes no rows of its own. With match: true
    // (BUB-716) its pattern still matches, as rows of the kept entry, so the places judged under it stay where they are.
    if (entry.redirectTo && !entry.redirectMatch) continue
    if (entry.kind === 'phrase') {
      const owner = entry.redirectTo ? entries.get(entry.redirectTo) : entry
      const { patterns, expanded, checkForms, opened } = phrasePatternsOf(entry, verbForms, formsOf, nounPlurals)
      const check = withCheckForms(entry, checkForms)
      // 首词有动词变形的写法（dates back、walks of life）；close to（离……近）没有，(close) to the public 不算它。
      const verbal = patterns.some(([head]) => typeof head === 'string' && allVerbForms.has(fold(head)))
      for (const pattern of patterns) {
        const first = typeof pattern[0] === 'string' ? fold(pattern[0]) : null
        if (!phraseIndex.has(first)) phraseIndex.set(first, [])
        // 夹宾语的：展开出来的都过护栏；原形的只管「动词开头、小品词结尾」（so … that、not only … but also 不管）。空位是 sb/sth、
        // 以小品词结尾的短语首词都是动词（词条里核过），不用再查词性：key 在单词词条里没有动词形态，查了反而漏掉 key {sth} in。
        const guarded = (hasMiddleSlot(pattern) && expanded.includes(pattern)) || (hasMiddleObject(pattern) && (endsInParticle(pattern) || entry.pattern.separable))
        const slot = pattern.find(isModifierSlot)
        const fits = slot ? (items, fixed) => modifiersFit({ words: items.slice(fixed[0] + 1, fixed[1]).map(item => item.word).filter(word => word !== '-'),
          before: items[fixed[0] - 1]?.word, after: items[fixed.at(-1) + 1]?.word, verb: fold(entry.pattern.tokens[0]), slot, verbForms: allVerbForms })
          : guarded ? (items, fixed) => objectFits(items, fixed, slotForms)
            : pattern[1]?.slot === 'pronoun' ? pronounFits : entry.pattern?.inflects && expanded.includes(pattern) ? (items, fixed) => verbFits(items, fixed, slotForms, pattern)
              : opened.includes(pattern) ? (items, fixed) => verbHere(items, fixed, slotForms, fold(entry.pattern.tokens[0])) : null
        // 连着写的「动词＋小品词 / 介词」：先看这几个词是不是只是碰巧挨着（BUB-611）。
        const verbHead = pattern.length === 2 && endsInParticle(pattern, true) && typeof pattern[0] === 'string' && patterns.some(other => other !== pattern && other[1]?.slot !== 'pronoun' && other.at(-1) === pattern[1] && allVerbForms.has(fold(String(other[0]))))
        phraseIndex.get(first).push({ entry, owner, pattern, check, fits, verbHead, verbal, whole: Boolean(entry.pattern?.modifiers) && expanded.includes(pattern) })
      }
    } else if (indexedWordEntry(entry)) {
      for (const form of formsOf(entry)) {
        const key = fold(form)
        if (!wordIndex.has(key)) wordIndex.set(key, new Set())
        wordIndex.get(key).add(entry)
      }
      spelled.push(entry)
    }
  }
  yield
  // 没有词条认领的写法才按 spelledForms 归（writings → write，cafe → café）。
  const loose = new Map()
  for (const entry of spelled) for (const form of spelledForms({ ...entry, forms: entry.forms.filter(({ tags }) => isStandardSearchForm(tags)) })) {
    const key = fold(form)
    if (!wordIndex.has(key)) loose.set(key, (loose.get(key) ?? new Set()).add(entry))
  }
  for (const [key, claims] of loose) wordIndex.set(key, claims)
  // steps(paperId, block) yields after each sentence, so one very long block (a whole article merged into
  // one paragraph) still gives the event loop back; the plain call runs it to the end.
  function* steps(paperId, block) {
    const { raw, groupId, kind, id, hash } = block
    // 完形选项的空前空后几个词（blocksOf 的 gap）：只给标了 pattern.gap 的短语看（BUB-716）。
    const around = block.gap && [block.gap.before, block.gap.after].map(side => tokens(side).map(t => ({ word: fold(t[0]), capital: /^\p{Lu}/u.test(t[0]) })))
    const fitsGap = (entry, items, fixed) => Boolean(around && entry.pattern.gap && fixed.length === items.length)
      && contextFits(entry.pattern.gap, [...around[0], ...items, ...around[1]], fixed.map(at => at + around[0].length), slotForms)
    const source = { paperId, groupId, [kind === 'paragraph' ? 'paragraphId' : 'questionId']: id, blockHash: hash }
    const rows = new Map()
    const strayRows = []
    const normalized = normalizePhraseText(raw)
    for (const [i, sentence] of indexSentences(raw).entries()) {
      const text = sentence.text.trim()
      if (!text) continue
      const origin = sentence.start + sentence.text.length - sentence.text.trimStart().length
      const skip = text.match(/^\([a-z -]+\)\s*/iu)?.[0].length ?? 0
      // 10 am 的 am 按 a.m. 找；IT、WHO 保留大写，单词和短语里的 it、who 都对不上它（BUB-620）。
      const cut = tokens(text).filter(t => t.index >= skip).map(t => {
        const [start, end] = [origin + t.index, origin + t.index + t[0].length]
        return { word: fold(t[0]), start, end, capital: /^\p{Lu}/u.test(t[0]), ...occurrenceWord(raw, start, end) }
      })
      const items = empty.test(groupId) && gap.test(text) ? breakAtGaps(cut, text, origin) : cut
      // turn the trophy (奖杯) over：括号里的中文注释不是句子里的词，配短语时跳过（BUB-715）。
      const plainItems = withoutGlosses(items)
      const hinted = items === cut ? items : hintsAsVerbs(items, text, origin)
      // cut：词尾不算进这一处的长度（author's 只盖 author）。
      const add = (entry, fixed, extra, check = entry, cut = 0, from = items) => {
        const parts = []
        for (const j of fixed) {
          if (fixed.includes(j - 1) && !from[j].afterGloss) parts.at(-1)[1] = from[j].end - cut
          else parts.push([from[j].start, from[j].end - cut])
        }
        const [start, end] = [parts[0][0], parts.at(-1)[1]]
        const span = indexPhraseOccurrence(raw, { start: origin, text }, [start, end],
          parts.length > 1 ? parts : undefined)
        const row = { ...source, entryId: entry.entryId, sentence: i + 1, ...span, ...extra }
        if (entry.kind === 'phrase' && !locatePhraseOccurrence(normalized, row, text, check)) return
        rows.set(JSON.stringify([row.entryId, row.sentence, row.start, row.end, row.parts]), row)
      }
      for (const [j, item] of items.entries()) {
        const pointedTo = pointed.size ? pointedEntry(pointed, raw, item) : null
        if (pointedTo) {
          add(pointedTo.entry, [j], undefined, undefined, pointedTo.cut)
          continue
        }
        // 先查整个词；查不到、又是名词所有格（author's、students'）时按去尾后的词查。
        // 还查不到、带重音的（résumé）按去掉重音的写法查；长度不变，定位不受影响。
        const base = wordIndex.has(item.word) ? null : nounPossessiveBase(item.word)
        const written = base !== null && (wordIndex.has(base) || wordIndex.has(withoutAccents(base))) ? base : item.word
        const plain = wordIndex.has(written) ? null : withoutAccents(written)
        const word = plain !== null && wordIndex.has(plain) ? plain : written
        const cut = item.word.length - written.length
        const candidates = wordIndex.get(word)
        if (candidates?.size) {
          const exact = [...candidates].filter(e => fold(e.headword) === word)
          // 只归一个词条的（led → lead）不带 ambiguous 时也照归；两边都列的只在歧义模式里用。
          const shared = Object.hasOwn(sharedForms, word) && (ambiguous || sharedForms[word].length === 1)
            ? sharedForms[word].map(id => entries.get(id)).filter(entry => entry && !entry.redirectTo) : []
          const choices = shared.length ? shared : exact.length ? exact : [...candidates]
          if (choices.length === 1) add(choices[0], [j], undefined, undefined, cut)
          else if (ambiguous) for (const choice of choices) add(choice, [j], { ambiguous: true }, undefined, cut)
        } else if (strays && !item.apart && /^\p{L}/u.test(item.word)) {
          const span = indexPhraseOccurrence(raw, { start: origin, text }, [item.start, item.end])
          strayRows.push({ sentence: i + 1, sentenceStart: span.sentenceStart, start: span.start, end: span.end,
            surface: span.surface, fold: item.word })
        }
        const at = plainItems === items ? j : plainItems.indexOf(item)
        if (at < 0) continue
        for (const { entry, owner, pattern, check, fits, whole, verbHead } of [...phraseIndex.get(item.word) ?? [], ...phraseIndex.get(null) ?? []]) {
          for (const fixed of matchPattern(pattern, plainItems, at, coordinated)) {
            if (fixed.length && followedAsRequired(entry, plainItems, fixed) && !(fixed.length > 1 && plainItems[fixed.at(-1)].word === 'at' && AT_PHRASE.has(plainItems[fixed.at(-1) + 1]?.word)) && !(verbHead && plainWords(entry, plainItems, fixed)) && (!entry.pattern?.contexts || contextFits(entry.pattern.contexts, plainItems, fixed, slotForms) || fitsGap(entry, plainItems, fixed)) && (!fits || fits(plainItems, fixed))) add(owner, fixed, whole ? { whole } : undefined, check, 0, plainItems)
          }
        }
      }
      if (hinted !== items) for (const [at, item] of hinted.entries()) {
        if (!item.hint) continue
        for (const { entry, owner, pattern, check, fits, verbHead, verbal } of phraseIndex.get(item.word) ?? []) {
          for (const fixed of matchPattern(pattern, hinted, at, coordinated)) {
            if (hintFits(pattern, verbal, hinted, fixed, slotForms) && followedAsRequired(entry, hinted, fixed) && !(verbHead && plainWords(entry, hinted, fixed)) && (!entry.pattern?.contexts || contextFits(entry.pattern.contexts, hinted, fixed, slotForms)) && (!fits || fits(hinted, fixed))) add(owner, fixed, undefined, check, 0, hinted)
          }
        }
      }
      yield
    }
    const result = [...rows.values()]
    if (strays) result.strays = strayRows
    return result
  }
  const match = (paperId, block) => {
    const run = steps(paperId, block)
    for (;;) {
      const step = run.next()
      if (step.done) return step.value
    }
  }
  match.steps = steps
  return match
}

// 提示词是动词、后面紧跟着小品词或固定名词的才认。in、at 多半是普通介词（(hold) in Beijing、(play) at banquets），只认写了宾语位的
// （engage in sth）；to 后面是动词原形的是不定式（(tie) to endure）。
const AFTER_HINT = new Set(['out', 'up', 'off', 'down', 'away', 'back', 'over', 'through', 'across', 'along', 'forward', 'into', 'on', 'to', 'for', 'with', 'from', 'of', 'about', 'apart', 'aside', 'together', 'place', 'part', 'advantage', 'full', 'care'])
const hintFits = (pattern, verbal, items, fixed, forms) => verbal && (AFTER_HINT.has(pattern[1]) || (/^(?:in|at)$/u.test(pattern[1]) && pattern.length > 2))
  && !(pattern[1] === 'to' && pattern.length === 2 && forms.verbs.has(items[fixed.at(-1) + 1]?.word))

// stopped talking at once、getting at least 150 minutes：at 归后面的固定搭配。
const AT_PHRASE = new Set(['once', 'least', 'times'])

// pattern.followedBy (optional): the token right after the match must be one of these, e.g. w:that-is only
// as「即」before a comma ("that is, …"), not the relative clause "a system that is gaining".
function followedAsRequired(entry, items, fixed) {
  const required = entry.pattern?.followedBy
  return !required?.length || required.includes(items[fixed.at(-1) + 1]?.word)
}

// 括号里有中文、没有英文的一段整个去掉；后一个词标 afterGloss，固定词不能跨过它连成一段。没有注释时原样返回。
function withoutGlosses(items) {
  if (!items.some(({ word }) => /^\p{Script=Han}/u.test(word))) return items
  const out = []
  let afterGloss = false
  for (let i = 0; i < items.length; i++) {
    if (/^[(（]$/u.test(items[i].word)) {
      let end = i + 1
      while (end < items.length && !/^[()（）]$/u.test(items[end].word)) end++
      const inside = items.slice(i + 1, end)
      if (/^[)）]$/u.test(items[end]?.word ?? '') && inside.some(({ word }) => /\p{Script=Han}/u.test(word)) && !inside.some(({ word }) => /\p{Script=Latin}/u.test(word))) {
        afterGloss = out.length > 0
        i = end
        continue
      }
    }
    if (afterGloss) items[i].afterGloss = true
    out.push(items[i])
    afterGloss = false
  }
  return out.length === items.length ? items : out
}

// 倒装里的主语：一个主格代词，或一个大写的名字（was Mike supposed to），或 the 加一两个词（would the man like to）。
function subjectEnds(items, at) {
  const { word, capital } = items[at]
  const nouns = clauseSubject(items, at)
  if (nouns.length) return nouns
  // as these people are known：指示词后面可以还有一两个词。
  if (word === 'these' || word === 'those' || word === 'this') return [1, 2, 3].filter(length => items.slice(at + 1, at + length).every(item => slotWord.test(item.word))).map(length => at + length)
  if (SUBJECT_PRONOUNS.has(word) || (capital && slotWord.test(word))) return [at + 1]
  return word === 'the' || pronounPossessive.test(word) ? [2, 3].filter(length => items.slice(at + 1, at + length).every(item => slotWord.test(item.word))).map(length => at + length) : []
}

function matchPattern(pattern, items, at, coordinated, step = 0, fixed = []) {
  if (step === pattern.length) return [fixed]
  const item = items[at]
  if (!item) return []
  const token = pattern[step]
  if (typeof token === 'string') {
    return item.word === fold(token) ? matchPattern(pattern, items, at + 1, coordinated, step + 1, [...fixed, at]) : []
  }
  if (token.slot === "one's") {
    // on one's own 只认物主代词：on the company's own evaluation 不是「独自」。
    const pronounOnly = pattern[step + 1] === 'own'
    // 名词所有格前面可以还有一两个词：strike fear into a child's heart、in his brother's shadow。固定词只算带 's 的那个。
    const owner = step === 0 || pronounOnly ? [0] : [0, 1, 2]
    for (const skip of owner) {
      const word = items[at + skip]?.word
      if (!word || !slotWord.test(word)) return []
      if (skip === 0 ? pronounPossessive.test(word) || (!pronounOnly && isNounPossessive(word)) : isNounPossessive(word)) {
        // his brother's：先看有没有名词所有格，没有才认 his 自己。
        const own = matchPattern(pattern, items, at + skip + 1, coordinated, step + 1, [...fixed, at + skip])
        if (own.length) return own
      }
    }
    return []
  }
  const matches = []
  if (isModifierSlot(token)) {
    // 连字号单独成词（a 5-minute break），不算一个修饰词。
    for (let length = 1, words = 0; words <= MAX_MODIFIERS; length++) {
      const word = items[at + length - 1]?.word
      if (word !== '-' && !slotWord.test(word ?? '')) break
      if (word !== '-') words++
      if (words <= MAX_MODIFIERS) matches.push(...matchPattern(pattern, items, at + length, coordinated, step + 1, fixed))
    }
    return matches
  }
  if (token.slot === 'subject') return subjectEnds(items, at).flatMap(end => matchPattern(pattern, items, end, coordinated, step + 1, fixed))
  if (token.slot === 'pronoun') {
    const length = pronounLength(items, at)
    return length ? matchPattern(pattern, items, at + length, coordinated, step + 1, fixed) : []
  }
  if (token.slot === 'measure') return measureLengths(items, at).flatMap(length => matchPattern(pattern, items, at + length, coordinated, step + 1, fixed))
  if (token.slot === 'adverb') return isAdverb(item.word) ? matchPattern(pattern, items, at + 1, coordinated, step + 1, fixed) : []
  // 句末的宾语正好是完形、语法填空的空（when it came to __44__、take it out on __53__ people，BUB-715）：固定词都齐了，照认。
  if (step > 0 && step === pattern.length - 1 && isObjectSlot(token) && (item.word === '_' || item.word === GAP_BREAK)) return [fixed]
  // 句末的宾语带引号（boiled values down to “social justice”）：引号不算词。
  if (step > 0 && step === pattern.length - 1 && isObjectSlot(token) && /^[“"‘]$/u.test(item.word) && slotWord.test(items[at + 1]?.word ?? '')) return [fixed]
  for (let length = 1; length <= 3 && slotWord.test(items[at + length - 1]?.word ?? ''); length++) {
    matches.push(...matchPattern(pattern, items, at + length, coordinated, step + 1, fixed))
  }
  if (step > 0 && step < pattern.length - 1 && isObjectSlot(token)) {
    const words = []
    const long = pattern.length - step > 2
    for (let i = at; i < items.length && words.length < MAX_LONG_OBJECT && slotWord.test(items[i].word); i++) {
      words.push(items[i].word)
      if (words.length <= 3) continue
      const quantity = quantityOf(words)
      if ((quantity && words.length - quantity <= 3) || (long && coordinated.long(words))) matches.push(...matchPattern(pattern, items, i + 1, coordinated, step + 1, fixed))
    }
  }
  // 中间的宾语是「A and B」「A, B and C」时可以更长（bring stories of adventure, world cultures and wild places to life）。
  if (step > 0 && step < pattern.length - 1 && isObjectSlot(token)) {
    const words = []
    for (let i = at; i < items.length && words.filter(word => word !== ',').length < MAX_COORDINATED && (items[i].word === ',' || slotWord.test(items[i].word)); i++) {
      words.push(items[i].word)
      if ((words.length > 3 || words.includes(',')) && (words.includes('and') || words.includes('or')) && coordinated(words)) {
        matches.push(...matchPattern(pattern, items, i + 1, coordinated, step + 1, fixed))
      }
    }
  }
  return matches
}

const envelope = row => [row.sentenceStart + row.start, row.sentenceStart + row.end]
const overlap = ([a, b], [c, d]) => a < d && c < b
const AS_PRONOUN = new Set(['w:each-other', 'w:one-another'])
export function phraseWinners(rows, priority = () => 0) {
  const accepted = []
  // whole：中间夹修饰词的（made a lot of sense）按整段比长短，不让里面的 a lot of 抢走；和一字不差的词条（play a leading role in）
  // 一样长时让后者。each other 相当于一个代词，词数一样时让给夹着它的短语（cancel each other out，BUB-600）。
  const parts = row => row.whole ? [[row.start, row.end]] : row.parts ?? [[row.start, row.end]]
  // 夹在空位里的词不算这个短语的：are first aid workers supposed to 的 first aid 照样自己成一行（BUB-715）。中间夹修饰词的（whole）照旧整段算。
  const betweenParts = (outer, inner) => {
    const [from, to] = envelope(inner).map(at => at - outer.sentenceStart)
    return parts(outer).some(([, end], i, all) => i + 1 < all.length && end <= from && to <= all[i + 1][0])
  }
  const length = row => parts(row).reduce((sum, [a, b]) => sum + b - a, 0)
  const words = row => parts(row).reduce((sum, [a, b]) =>
    sum + [...row.sentenceText].slice(a, b).join('').split(/\s+/u).length, 0)
  for (const row of [...rows].sort((a, b) => priority(b) - priority(a) || words(b) - words(a) || AS_PRONOUN.has(a.entryId) - AS_PRONOUN.has(b.entryId) || length(b) - length(a) ||
    Boolean(a.whole) - Boolean(b.whole) ||
    envelope(a)[0] - envelope(b)[0] || envelope(a)[1] - envelope(b)[1] || a.entryId.localeCompare(b.entryId))) {
    if (!accepted.some(previous => overlap(envelope(previous), envelope(row)) && !betweenParts(previous, row) && !betweenParts(row, previous))) accepted.push(row)
  }
  return accepted
}

// answers: mark options as correct and add short text answers (grammar-fill word forms) as
// 'answer' blocks. Only the publication indexer asks for them; callers gate answer data.
const answerLetters = answer => typeof answer === 'string' && /^[A-G]+$/u.test(answer.trim()) ? new Set(answer.trim()) : null
// 正文里 __45__ 前后各最多四个词，不出这一句、不过别的空。没有这个空（阅读题）给 null。
function gapWords(passage, number) {
  for (const text of passage) {
    const parts = typeof text === 'string' ? text.split(new RegExp(`_{2,}\\s*${String(number).replace(/[^\p{L}\p{N}]/gu, '\\$&')}\\s*_{2,}`, 'u')) : []
    if (parts.length !== 2) continue
    const near = part => part.replace(/_{2,}\s*\d+\s*_{2,}/gu, '.')
    return { before: near(parts[0]).split(/[.!?…]/u).at(-1).trim().split(/\s+/u).slice(-4).join(' '),
      after: near(parts[1]).split(/[.!?…]/u)[0].trim().split(/\s+/u).slice(0, 4).join(' ') }
  }
  return null
}

export function blocksOf(paper, { answers = false } = {}) {
  const blocks = {}
  for (const group of paper.groups) {
    const { groupId } = group
    const add = (kind, id, locator, raw, stableId = id) => {
      if (typeof raw !== 'string' || !raw.trim()) return
      const hash = hashPhraseBlock(raw)
      const key = JSON.stringify([groupId, kind, stableId])
      assert(!blocks[key], `块 ID 重复 ${paper.paperId} ${key}`)
      const rawHash = createHash('sha256').update(raw).digest('hex')
      blocks[key] = { kind, raw, hash, rawHash, locator, groupId, id }
      return blocks[key]
    }
    group.passage?.paragraphs?.forEach((p, index) => {
      const block = add('paragraph', p.paragraphId ?? p.blockId ?? `paragraph:${index + 1}`,
        { paragraph: index + 1 }, p.text ?? inlineText(p.nodes))
      // 卷面合成一段的几截（joinedPassage.mjs）：各截的原编号和块内 code point 区间。
      if (block && p.parts) block.parts = p.parts.map(part => ({ id: part.paragraphId, start: part.start, end: part.start + [...part.text].length }))
    })
    const passage = (group.passage?.paragraphs ?? []).map(p => p.text ?? inlineText(p.nodes) ?? '')
    for (const q of group.questions ?? []) {
      const number = q.number ?? q.questionNo
      const id = q.questionId ?? `question:${number}`
      add('stem', id, { question: number }, q.stem)
      const duplicates = new Map()
      for (const o of group.optionBank?.length ? [] : q.options ?? []) {
        const text = o.content ?? o.text
        if (typeof text !== 'string' || !text.trim()) continue
        const hash = hashPhraseBlock(text)
        const ordinal = duplicates.get(hash) ?? 0
        duplicates.set(hash, ordinal + 1)
        const block = add('option', `${id}#option=${o.label}`, { question: number, option: o.label }, text,
          o.optionId && o.optionId !== `option:${id}:${o.label}` ? o.optionId : `${id}:${hash}:${ordinal}`)
        if (answers && block) block.correct = answerLetters(q.answer)?.has(o.label) ?? null
        const gapAround = block && gapWords(passage, number)
        if (gapAround) block.gap = gapAround
      }
      const text = typeof q.answer === 'string' ? q.answer.trim() : ''
      if (answers && text && !answerLetters(text) && /\p{Script=Latin}/u.test(text) && text.split(/\s+/u).length <= 8) {
        add('answer', `${id}#answer`, { question: number, answer: true }, text)
      }
    }
    const shared = new Set()
    for (const o of group.optionBank ?? []) {
      const text = o.text ?? o.content
      if (typeof text !== 'string' || !text.trim()) continue
      const stable = o.optionId && o.optionId !== `option:${o.label}` ? o.optionId : hashPhraseBlock(text)
      if (shared.has(stable)) continue
      shared.add(stable)
      const block = add('bank', `option-bank:${o.label}`, { optionBank: o.label }, text, stable)
      if (answers && block) block.correct = (group.questions ?? []).some(q => answerLetters(q.answer)?.has(o.label))
      blocks[JSON.stringify([groupId, 'bank', stable])].aliases = (group.questions ?? []).map(q =>
        `${q.questionId ?? `question:${q.number ?? q.questionNo}`}#option=${o.label}`)
    }
  }
  return blocks
}
