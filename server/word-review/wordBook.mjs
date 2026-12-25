// 上线用的精简词书（BUB-698）。文件由 scripts/word-books/build-runtime-books.mjs 生成，放在 server/ 下跟着版本走
// （data/ 到不了生产，见 scripts/verify-release-data-paths.mjs）。
// 第一行是目录（每张卡的词义编号、词条和字节数），后面一行一张卡：第一次用到才读目录，卡片用几张读几张，不整本留在内存里。
import { closeSync, openSync, readSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const WORD_BOOK_SCHEMA = 'word-book-runtime-v1'
export const WORD_BOOK_IDS = Object.freeze(['gaokao-core'])
export const wordBookFile = (bookId) => fileURLToPath(new URL(`../vocabulary-data/word-books/${bookId}.jsonl`, import.meta.url))

const HEAD_CHUNK = 256 * 1024

function readLineAt(fd, start) {
  const chunks = []
  for (let at = start; ;) {
    const chunk = Buffer.alloc(HEAD_CHUNK)
    const size = readSync(fd, chunk, 0, HEAD_CHUNK, at)
    const end = chunk.subarray(0, size).indexOf(10)
    chunks.push(chunk.subarray(0, end === -1 ? size : end))
    if (end !== -1 || size === 0) return Buffer.concat(chunks)
    at += size
  }
}

function withFile(file, read) {
  const fd = openSync(file, 'r')
  try {
    return read(fd)
  } finally {
    closeSync(fd)
  }
}

export function createWordBook(file) {
  let loaded = null
  function index() {
    if (loaded) return loaded
    loaded = withFile(file, (fd) => {
      const head = readLineAt(fd, 0)
      const { schemaVersion, cards } = JSON.parse(head.toString('utf8'))
      if (schemaVersion !== WORD_BOOK_SCHEMA) throw new Error(`word book ${file}: ${schemaVersion}`)
      let at = head.length + 1
      const places = new Map()
      for (const [senseKey, entryId, bytes] of cards) {
        places.set(senseKey, { senseKey, entryId, at, bytes })
        at += bytes + 1
      }
      return places
    })
    return loaded
  }
  return {
    /** 按学习次序：[{ senseKey, entryId }]。 */
    list: () => [...index().values()],
    has: (senseKey) => index().has(senseKey),
    /** 读几张卡的内容：词义编号 → 卡。书里没有的不在结果里。 */
    read(senseKeys) {
      const places = [...new Set(senseKeys)].flatMap((key) => index().get(key) ?? [])
      if (places.length === 0) return new Map()
      return withFile(file, (fd) => new Map(places.map(({ senseKey, at, bytes }) => {
        const line = Buffer.alloc(bytes)
        readSync(fd, line, 0, bytes, at)
        return [senseKey, JSON.parse(line.toString('utf8'))]
      })))
    },
  }
}

/** 几本书合起来用。同一个词义在几本里都有时，算前面那本的。 */
export function createWordBooks(books = Object.fromEntries(WORD_BOOK_IDS.map((id) => [id, createWordBook(wordBookFile(id))]))) {
  const all = Object.values(books)
  return {
    ids: Object.keys(books),
    list(bookIds) {
      const seen = new Map()
      for (const id of bookIds) for (const item of books[id]?.list() ?? []) if (!seen.has(item.senseKey)) seen.set(item.senseKey, item)
      return [...seen.values()]
    },
    has: (senseKey, bookIds = Object.keys(books)) => bookIds.some((id) => books[id]?.has(senseKey)),
    read(senseKeys) {
      const result = new Map()
      for (const book of all) for (const [key, card] of book.read(senseKeys)) if (!result.has(key)) result.set(key, card)
      return result
    },
  }
}

/**
 * 小测里先给哪张图：选项是单词原形，句中也是原形的读得通，排最前；再是句中变了形的；没有句子的最后。
 * 构建时按它排，出卡时只在最好的那一档里轮换。
 */
export const quizImageRank = ({ en, target }, headword) => {
  if (!en || !target) return 2
  return en.slice(target.start, target.end).toLowerCase() === headword.toLowerCase() ? 0 : 1
}

export function wordBookText(cards, head = {}) {
  const lines = cards.map((card) => JSON.stringify(card))
  const index = cards.map((card, i) => [card.senseKey, card.entryId, Buffer.byteLength(lines[i])])
  return `${[JSON.stringify({ schemaVersion: WORD_BOOK_SCHEMA, ...head, cards: index }), ...lines].join('\n')}\n`
}
