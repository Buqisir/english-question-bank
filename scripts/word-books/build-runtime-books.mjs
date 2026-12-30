#!/usr/bin/env node
// 上线用的精简词书（BUB-698）：从 data/vocabulary/word-books/cards-v1.json 挑出背词要用的字段，写到 server/vocabulary-data/word-books/。
// cards-v1.json 有 11 MB，又在 data/ 下，到不了生产。先跑 build-word-books.mjs，再跑这个。
//
//   node scripts/word-books/build-runtime-books.mjs           生成
//   node scripts/word-books/build-runtime-books.mjs --check   核对提交的文件和重新生成的一致
//
// 现在只出高中词书每个词最常考的那个意思。要加别的意思，把 senses 改成 'all'；要加一本书，在 BOOKS 里加一行，
// 再加进 server/word-review/wordBook.mjs 的 WORD_BOOK_IDS。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readJson, ROOT } from './sources.mjs'
import { shortGloss } from '../../shared/word-books/shortGloss.mjs'
import { plainPos } from '../../shared/word-books/pos.mjs'
import { pronunciationsFor } from '../../shared/paper-dictionary/pronunciations.mjs'
import { wordAudioOf } from '../../server/paper-dictionary/wordAudio.mjs'
import { quizImageRank, wordBookFile, wordBookText } from '../../server/word-review/wordBook.mjs'

export const BOOKS = [{ bookId: 'gaokao-core', senses: 'primary' }]
export const MAX_SENTENCE = 130
export const MAX_BYTES = 3 * 1024 * 1024
const IDEAL_SENTENCE = 75

const DATA = 'data/vocabulary/word-books'

/** 句中的目标词（UTF-16 区间）；先按整词找；没有就找含着它的那个词（标的是 mushroom，句里是 mushrooms）。 */
function rangeOf(sentence, highlight) {
  if (!highlight) return null
  const escaped = highlight.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').exec(sentence) ?? new RegExp(`\\p{L}*${escaped}\\p{L}*`, 'iu').exec(sentence)
  return match ? { start: match.index, end: match.index + match[0].length } : null
}

// 一定是谓语的几种：助动词、be、情态动词；人称代词后面紧跟的词；和过去分词不同形的过去式；实义动词的 -s / -ed 后面紧跟宾语。
// 单看词形分不出的（built 可能是修饰语）不算。
const FINITE = /\b(?:am|is|are|was|were|has|have|had|do|does|did|can|could|will|would|shall|should|may|might|must|cannot)\b|\p{L}[’'](?:re|ve|ll|m|d)\b|n[’']t\b|\b(?:it|that|there|he|she|what|who|here)[’']s\b/iu
const SUBJECT_VERB = /\b(?:I|[Yy]ou|[Hh]e|[Ss]he|[Ii]t|[Ww]e|[Tt]hey|[Tt]here|[Ee]veryone|[Pp]eople)\s+(?!and\b|or\b|to\b|of\b|in\b|on\b|at\b|for\b|with\b|from\b|by\b|as\b|but\b|the\b|a\b|an\b|my\b|your\b|his\b|her\b)(?:\p{L}+ly\s+)?\p{L}{2,}/u
const PAST = /\p{L}\s(?:broke|gave|took|went|came|began|ran|wrote|saw|knew|grew|threw|drove|chose|spoke|rose|fell|ate|drank|sang|flew|wore|drew|became|forgot|woke|shook|stole|swam)\b/u
const VERB_OBJECT = /\p{L}\s(?:\p{Ll}{2,}(?:[^s\P{Ll}]s|ed)|stood|found|made|left|felt|kept|held|brought|told|said|met|sat|led|built|won|lost|sent|spent|bought|taught|thought|caught|put)\s(?:the|an?|his|her|their|its|our|my|your|them|him|us|me|it)\b/u
/** 开头是介词短语、不定式或 -ing：后面要有逗号，逗号后面是一句。 */
const OPENS_HALF = /^(?:To|By|In|On|At|For|From|With|Without|After|Before|Of|About|Through|During|As|If|When|While|Because|Although|Though|Since|Unless|Until|Whether|That|Which|Who|Whose|\p{Lu}\p{L}+ing)\b/u
const count = (text, mark) => text.split(mark).length - 1

/** 是不是完整的一句：至少 6 个词，有主语和谓语，引号括号成对。宁可漏掉好句子（有教学句顶上），不放半句进来。 */
export function wholeSentence(text) {
  if (!/^["“‘]?\p{Lu}/u.test(text) || !/[.!?]["”’]?$/u.test(text)) return false
  if (count(text, '“') !== count(text, '”') || count(text, '"') % 2 || count(text, '(') !== count(text, ')') || count(text, '（') !== count(text, '）')) return false
  // 句子里夹着的另一句的后半截（… said. He …）也不要。
  const plain = text.replace(/["“”‘]/gu, '')
  if ((plain.match(/[\p{L}\p{N}][\p{L}\p{N}’'.-]*/gu) ?? []).length < 6) return false
  const hasClause = (part) => [FINITE, SUBJECT_VERB, PAST, VERB_OBJECT].some((sign) => sign.test(part))
  if (!OPENS_HALF.test(plain)) return hasClause(plain)
  const comma = plain.indexOf(',')
  // -ing 开头的也可能是主语（Reading is …）：助动词要在前几个词里。
  return (comma > 0 && hasClause(plain.slice(comma + 1))) || (/^\p{Lu}\p{L}+ing\b/u.test(plain) && FINITE.test(plain.split(/\s+/u).slice(1, 5).join(' ')))
}

/** 只要连续文本里的句子：选项和题干在台账里只有题号、没有段落号。改错题的原文故意有错，应用文的是写作要求，也不要。 */
const fromPassage = ({ groupId, locator }) => Boolean(locator.paragraphId) && !/error-correction|writing[-.]application/u.test(groupId)

/**
 * 短而干净、标得出目标词的真题句：不带题号空格（__47__）、标点前后空格没排错、是完整的一句、不带中文注释。
 * notes: true 放宽到可以带卷面上的中文注释，但不能紧跟在目标词后面（那就是答案）。
 */
export function usableExamSentence({ text, target, tier, source }, { notes = false } = {}) {
  const chinese = notes ? /^\s*[（(]\p{Script=Han}/u.test(text.slice(target?.end)) : /\p{Script=Han}/u.test(text)
  return tier === 'gaokao' && fromPassage(source) && text.length <= MAX_SENTENCE && !chinese && !/_{2,}|…|\n|\s{2,}|--|%\p{L}|\s[,;.!?]|,\p{L}/u.test(text)
    && !/^(?:Paragraph|Para\.?)\s*\d/iu.test(text) && wholeSentence(text)
    && Number.isInteger(target?.start) && target.end > target.start && target.end <= text.length
}

/**
 * target 是在卷面句子里的位置；词条里的句子删过题号空格，有 446 句对不上（BUB-701）。
 * 标出来的字要和台账这一处记的词一样（台账没有这一处的，要是这个词的一种写法），也要正好是整词，不然换一句。
 */
export function targetFits({ text, target }, { surface, spellings }) {
  const letter = (char) => /[\p{L}\p{N}]/u.test(char ?? '')
  const marked = text.slice(target.start, target.end)
  // 台账把 a.m. 记成 a：只标出一个字母的，得就是这个词。
  if (marked.length === 1 && !spellings.has(marked.toLowerCase())) return false
  return (surface ? marked === surface : spellings.has(marked.toLowerCase())) && !letter(text[target.start - 1]) && !letter(text[target.end])
}

// 人工挑出来不上卡的真题句（teaching-examples-v1.json 的 hiddenExam）。
const hiddenExam = new Set(readJson(`${DATA}/teaching-examples-v1.json`).hiddenExam.map(({ exampleId }) => exampleId))

const ledgers = new Map()
/** 台账里这一处卷面上的词。 */
function surfaceOf({ source, target }, entryId) {
  const { paperId, locator } = source
  if (!ledgers.has(paperId)) {
    const file = new URL(`server/paper-dictionary/otter-data/occurrences/${paperId}.ndjson`, ROOT)
    ledgers.set(paperId, new Map((existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter(Boolean).map((line) => {
      const row = JSON.parse(line)
      return [[row.entryId, row.paragraphId ?? row.questionId, row.sentence, row.start, row.end].join('|'), row.surface]
    })))
  }
  return ledgers.get(paperId).get([entryId, locator.paragraphId ?? locator.questionId, locator.sentence, target.start, target.end].join('|'))
}

/** used：前面的卡已经用过的句子。能不重就不重，都用过了才重。学生先看这一句猜意思，再看主图和图下的句子，所以也避开主图那句。 */
function exampleOf(card, sense, { main, others }, spellings, used, taught) {
  const exam = (options) => (sense?.examples ?? [])
    .filter((example) => !hiddenExam.has(example.exampleId) && usableExamSentence(example, options) && targetFits(example, { surface: surfaceOf(example, card.entryId), spellings }))
    .sort((a, b) => Math.abs(a.text.length - IDEAL_SENTENCE) - Math.abs(b.text.length - IDEAL_SENTENCE) || a.exampleId.localeCompare(b.exampleId))
    .map(({ text, target, source }) => ({ en: text, zh: null, target: { start: target.start, end: target.end }, from: { paperId: source.paperId, groupId: source.groupId } }))
  const written = (rows) => rows.flatMap(({ english, chinese, highlight }) => {
    const target = rangeOf(english, highlight)
    return target ? [{ en: english, zh: chinese ?? null, target, from: null }] : []
  })
  const captionsOf = (pictures) => pictures.flatMap(({ caption }) => caption ?? [])
  const underMain = new Set(captionsOf(main).map(({ english }) => english))
  // 小测先用第一张轮换图：它的句子也别先给学生看过。
  const inQuiz = new Set(captionsOf(others.slice(0, 1)).map(({ english }) => english))
  const teaching = written(card.teachingExamples)
  const passages = exam()
  const fresh = ({ en }) => !underMain.has(en) && !inQuiz.has(en)
  const all = [
    ...passages.filter(fresh), ...teaching.filter(fresh), ...written(captionsOf(others.slice(1))).filter(fresh),
    ...[...passages, ...teaching].filter(({ en }) => !underMain.has(en)),
    // 实在没有别的：和主图同一句，页面上去重。
    ...passages, ...teaching, ...written(captionsOf([...main, ...others])), ...exam({ notes: true }),
  ]
  // 卡上原来就是教学例句、现在还对得上这个意思的，不因为词条里多了真题句就换：配图是按它画的（BUB-736）。
  const best = teaching.find(({ en }) => en === taught) ?? all.find(({ en }) => !used.has(en)) ?? all[0] ?? null
  if (best) used.add(best.en)
  return best
}

const picture = (base, { image, caption }) => ({
  src: `${base}/${image.set}/${image.file}`, width: image.width ?? null, height: image.height ?? null, alt: image.alt ?? '',
  en: caption?.english ?? null, zh: caption?.chinese ?? null, highlight: caption?.highlight ?? null,
  target: caption?.english ? rangeOf(caption.english, caption.highlight) : null,
})

/** 能给学生看的图。句子图离开它的句子看不懂，没有句子就不要。 */
const showable = ({ image, caption }) => Boolean(image?.display && image.set && (image.mode !== 'sentence-scene' || caption?.english))

/** 这张卡念的那条新录音（BUB-785）：词形卡（rewarding）按义项，其余按这个意思的读音，短语按词条。 */
export function newAudioOf(card, entry) {
  if (card.headwordForm) return wordAudioOf(`${card.senseId}@form`)
  const { pronunciationId } = pronunciationsFor(entry, [card.senseId])[0] ?? {}
  return (pronunciationId && wordAudioOf(pronunciationId)) || (entry.kind === 'phrase' ? wordAudioOf(entry.entryId) : null)
}

export function runtimeCard({ card, sense, recorded = null, forms = [], rotation = [], basePath, glossOf, used = new Set(), taught = null }) {
  const main = [{ image: card.image, caption: card.image?.boundExample }].filter(showable)
  const headword = card.headwordForm ?? card.headword
  const rank = ({ caption }) => quizImageRank({ en: caption?.english, target: rangeOf(caption?.english ?? '', caption?.highlight) }, headword)
  const others = rotation.map((image) => ({ image, caption: image.caption })).filter(showable).sort((a, b) => rank(a) - rank(b))
  const example = exampleOf(card, sense, { main, others }, new Set([card.headword, ...forms].map((form) => form.toLowerCase())), used, taught)
  if (!example) throw new Error(`${card.senseId}：真题句、教学句、图上的句子一句都没有`)
  // 文字按来源词现在的释义算，不抄卡片文件里存的那份：那份可能是旧规则出的。
  const choices = card.distractors.map(({ fromSenseId, fromHeadword }) => ({ text: shortGloss(glossOf.get(fromSenseId)), fromHeadword }))
  if (choices.length !== 2) throw new Error(`${card.senseId}：干扰项不是两个`)
  // 有新录音放新的，没有的先留旧录音。
  const audio = (accent) => recorded?.[accent] ?? (card.audio?.accents.includes(accent) ? `${basePath.audio[accent]}/${card.audio.file}` : null)
  return {
    senseKey: `sense:${card.senseId}`,
    entryId: card.entryId,
    senseId: card.senseId,
    headword,
    pos: plainPos(card.pos),
    ipa: { uk: card.phonetics?.uk ?? null, us: card.phonetics?.us ?? null },
    audio: audio('uk') || audio('us') ? { uk: audio('uk'), us: audio('us') } : null,
    gloss: shortGloss(card.gloss),
    glossFull: card.gloss,
    distractors: choices,
    image: main[0] ? picture(basePath.images, main[0]) : null,
    altImages: others.map((item) => picture(basePath.images, item)),
    example,
  }
}

const rankOf = ({ gaokaoEntryId }) => Number(/-(\d{4})-/u.exec(gaokaoEntryId)?.[1])

export function buildRuntimeBook({ bookId, senses }) {
  const { cards } = readJson(`${DATA}/cards-v1.json`)
  const { items } = readJson(`${DATA}/books/${bookId}-v1.json`)
  const catalog = readJson(`${DATA}/catalog-v1.json`)
  const basePath = { audio: catalog.audio.basePath, images: catalog.images.basePath }
  const glossOf = new Map(cards.map((card) => [card.senseId, card.gloss]))
  const cardOf = new Map(cards.map((card) => [card.key, card]))
  const rotationOf = new Map(readJson('server/paper-dictionary/otter-data/sense-assets-v2.json').rows.map((row) => [row.senseId, row.rotation]))
  const seen = new Set()
  const used = new Set()
  // 上次生成的词书里用着教学例句的卡：senseId → 那一句。
  const taughtOf = new Map(existsSync(wordBookFile(bookId)) ? readFileSync(wordBookFile(bookId), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    .filter(({ example }) => example && !example.from).map(({ senseId, example }) => [senseId, example.en]) : [])
  // 真题里出现得多的在前，一样多按词频。
  return [...items].sort((a, b) => b.counts.gaokao - a.counts.gaokao || rankOf(a) - rankOf(b))
    .flatMap((item) => (senses === 'all' ? item.cards : item.cards.slice(0, 1)))
    .filter((key) => !seen.has(key) && seen.add(key))
    .map((key) => {
      const card = cardOf.get(key)
      const entry = readJson(`server/paper-dictionary/otter-data/entries/${card.entryId.replaceAll(':', '-')}.json`)
      const sense = entry.senses.find(({ senseId }) => senseId === card.senseId)
      if (!sense) throw new Error(`${card.senseId} 不在词典里，先重跑 build-word-books.mjs`)
      return runtimeCard({ card, sense, recorded: newAudioOf(card, entry), forms: entry.forms.map((form) => form.form ?? form), rotation: rotationOf.get(card.senseId) ?? [], basePath, glossOf, used, taught: taughtOf.get(card.senseId) })
    })
}

function main() {
  const check = process.argv.includes('--check')
  for (const book of BOOKS) {
    const cards = buildRuntimeBook(book)
    const text = wordBookText(cards, { bookId: book.bookId })
    const bytes = Buffer.byteLength(text)
    const file = wordBookFile(book.bookId)
    if (bytes > MAX_BYTES) throw new Error(`${book.bookId} 有 ${(bytes / 1024 / 1024).toFixed(2)} MB，超过 3 MB`)
    if (check) {
      if (readFileSync(file, 'utf8') !== text) throw new Error(`${path.relative(ROOT.pathname, file)} 过期，重跑 build-runtime-books.mjs`)
    } else {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
    const count = (test) => cards.filter(test).length
    console.log(`${book.bookId}：${cards.length} 张，${(bytes / 1024 / 1024).toFixed(2)} MB；真题句 ${count((card) => card.example.from)}，`
      + `和主图同一句 ${count((card) => card.image?.en === card.example.en)}，没有主图 ${count((card) => !card.image)}，没有轮换图 ${count((card) => !card.altImages.length)}，没有录音 ${count((card) => !card.audio)}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
