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
import { wordBookFile, wordBookText } from '../../server/word-review/wordBook.mjs'

export const BOOKS = [{ bookId: 'gaokao-core', senses: 'primary' }]
export const MAX_SENTENCE = 130
export const MAX_BYTES = 3 * 1024 * 1024
const IDEAL_SENTENCE = 75

const DATA = 'data/vocabulary/word-books'

/** 句中的目标词（UTF-16 区间）；先按整词找，再按写法找。 */
function rangeOf(sentence, highlight) {
  if (!highlight) return null
  const escaped = highlight.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').exec(sentence) ?? new RegExp(escaped, 'iu').exec(sentence)
  return match ? { start: match.index, end: match.index + match[0].length } : null
}

/**
 * 短而干净、标得出目标词的真题句：不带题号空格（__47__）、是完整的一句、不带中文注释。
 * notes: true 放宽到可以带卷面上的中文注释，但不能紧跟在目标词后面（那就是答案）。
 */
export function usableExamSentence({ text, target, tier }, { notes = false } = {}) {
  const chinese = notes ? /^\s*[（(]\p{Script=Han}/u.test(text.slice(target?.end)) : /\p{Script=Han}/u.test(text)
  return tier === 'gaokao' && text.length <= MAX_SENTENCE && !chinese && !/_{2,}|…|\n|\s{2,}/u.test(text)
    && /^["'“‘]?[A-Z]/u.test(text) && /[.!?]["'”’]?$/u.test(text)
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

function exampleOf(card, sense, pictures, spellings) {
  const exam = (options) => {
    const best = (sense?.examples ?? []).filter((example) => usableExamSentence(example, options) && targetFits(example, { surface: surfaceOf(example, card.entryId), spellings }))
      .sort((a, b) => Math.abs(a.text.length - IDEAL_SENTENCE) - Math.abs(b.text.length - IDEAL_SENTENCE) || a.exampleId.localeCompare(b.exampleId))[0]
    return best ? { en: best.text, zh: null, target: { start: best.target.start, end: best.target.end },
      from: { paperId: best.source.paperId, groupId: best.source.groupId } } : null
  }
  const clean = exam()
  if (clean) return clean
  const written = [...card.teachingExamples, ...pictures.flatMap(({ caption }) => caption ?? [])]
  for (const { english, chinese, highlight } of written) {
    const target = rangeOf(english, highlight)
    if (target) return { en: english, zh: chinese ?? null, target, from: null }
  }
  return exam({ notes: true })
}

const picture = (base, { image, caption }) => ({
  src: `${base}/${image.set}/${image.file}`, width: image.width ?? null, height: image.height ?? null, alt: image.alt ?? '',
  en: caption?.english ?? null, zh: caption?.chinese ?? null, highlight: caption?.highlight ?? null,
})

/** 能给学生看的图。句子图离开它的句子看不懂，没有句子就不要。 */
const showable = ({ image, caption }) => Boolean(image?.display && image.set && (image.mode !== 'sentence-scene' || caption?.english))

export function runtimeCard({ card, sense, forms = [], rotation = [], basePath }) {
  const main = [{ image: card.image, caption: card.image?.boundExample }].filter(showable)
  const others = rotation.map((image) => ({ image, caption: image.caption })).filter(showable)
  const example = exampleOf(card, sense, [...main, ...others], new Set([card.headword, ...forms].map((form) => form.toLowerCase())))
  if (!example) throw new Error(`${card.senseId}：真题句、教学句、图上的句子一句都没有`)
  const choices = card.distractors.map(({ gloss, fromHeadword }) => ({ text: gloss, fromHeadword }))
  if (choices.length !== 2) throw new Error(`${card.senseId}：干扰项不是两个`)
  const audio = (accent) => (card.audio?.accents.includes(accent) ? `${basePath.audio[accent]}/${card.audio.file}` : null)
  return {
    senseKey: `sense:${card.senseId}`,
    entryId: card.entryId,
    senseId: card.senseId,
    headword: card.headwordForm ?? card.headword,
    pos: card.pos,
    ipa: { uk: card.phonetics?.uk ?? null, us: card.phonetics?.us ?? null },
    audio: card.audio ? { uk: audio('uk'), us: audio('us') } : null,
    gloss: card.glossShort,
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
  const cardOf = new Map(cards.map((card) => [card.key, card]))
  const rotationOf = new Map(readJson('server/paper-dictionary/otter-data/sense-assets-v2.json').rows.map((row) => [row.senseId, row.rotation]))
  const seen = new Set()
  // 真题里出现得多的在前，一样多按词频。
  return [...items].sort((a, b) => b.counts.gaokao - a.counts.gaokao || rankOf(a) - rankOf(b))
    .flatMap((item) => (senses === 'all' ? item.cards : item.cards.slice(0, 1)))
    .filter((key) => !seen.has(key) && seen.add(key))
    .map((key) => {
      const card = cardOf.get(key)
      const entry = readJson(`server/paper-dictionary/otter-data/entries/${card.entryId.replaceAll(':', '-')}.json`)
      const sense = entry.senses.find(({ senseId }) => senseId === card.senseId)
      if (!sense) throw new Error(`${card.senseId} 不在词典里，先重跑 build-word-books.mjs`)
      return runtimeCard({ card, sense, forms: entry.forms.map((form) => form.form ?? form), rotation: rotationOf.get(card.senseId) ?? [], basePath })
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
      + `没有主图 ${count((card) => !card.image)}，没有轮换图 ${count((card) => !card.altImages.length)}，没有录音 ${count((card) => !card.audio)}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
