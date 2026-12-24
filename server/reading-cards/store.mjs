// 阅读小卡（跨学科、文化背景、俗语、百科，BUB-647）的存储与读取。
// 放法照连读标注：离线写好，按卷上传到侧库 <dir>/<paperId>.json，不进审卷包、不动封存清单、不进 git（含考题词句，仓库公开）。
// 「这是什么」全站只存一份，在 <dir>/concepts.json；一卷只存「在这篇里」和位置。
// 位置不在这里核对：页面按卷面真正显示的文字算指纹，对不上就不出（shared/reading-cards/cards.mjs）。
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import {
  READING_CARD_CONCEPTS_SCHEMA, READING_CARD_KINDS, READING_CARD_LEAF_KINDS, READING_CARDS_SCHEMA,
} from '../../shared/reading-cards/cards.mjs'
import { createPictures } from './pictures.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const GROUP_ID_PATTERN = /^[a-z0-9][a-z0-9:._-]{0,191}$/i
const HASH_PATTERN = /^[0-9a-f]{16}$/
// 防误传的上限，不是每篇几张的规矩：张数由内容定（Owner 2026-12-23）。
const MAX_CARDS = 2000
const OPTION_LEAF_KINDS = ['option', 'option-bank']
const CONCEPTS_FILE = 'concepts.json'
// 侧库里不是卷的文件，不能当 paperId。
const OWN_NAMES = ['concepts', 'pictures', 'papers']

export class ReadingCardsError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
const fail = message => { throw new ReadingCardsError(`阅读小卡无效：${message}`) }
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function text(value, where, max, { empty = false } = {}) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) fail(`${where} 不对`)
  return value
}

function validateConcept(id, concept) {
  if (!ID_PATTERN.test(id)) fail(`共用条目 ${id} 的编号不对`)
  if (!isObject(concept)) fail(`共用条目 ${id} 应为对象`)
  const category = text(concept.category, `${id} 类别`, 40)
  const [kind, subject, ...more] = category.split(' · ')
  if (!READING_CARD_KINDS.includes(kind) || more.length || (kind === '跨学科') !== Boolean(subject)) fail(`${id} 类别「${category}」不认识`)
  const sources = concept.sources ?? []
  if (!Array.isArray(sources) || sources.length > 20) fail(`${id} 出处不对`)
  return {
    category, title: text(concept.title, `${id} 标题`, 200), concept: text(concept.concept, `${id} 这是什么`, 600),
    sources: sources.map(source => text(source, `${id} 出处`, 1000)),
  }
}

/** 校验一卷的上传内容，返回只含已知字段的 { document, concepts, overwrite }。 */
export function validateReadingCards(body, expectedPaperId = null) {
  if (!isObject(body)) fail('不是 JSON 对象')
  if (body.schemaVersion !== READING_CARDS_SCHEMA) fail(`schemaVersion 应为 ${READING_CARDS_SCHEMA}`)
  const { paperId } = body
  if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId) || OWN_NAMES.includes(paperId)) fail('paperId 格式不对')
  if (expectedPaperId && paperId !== expectedPaperId) fail('paperId 与地址不一致')
  if (!Array.isArray(body.cards) || body.cards.length > MAX_CARDS) fail('cards 应为数组')
  if (body.concepts !== undefined && !isObject(body.concepts)) fail('concepts 应为对象')
  const overwrite = body.overwriteConcepts ?? []
  if (!Array.isArray(overwrite) || overwrite.some(id => typeof id !== 'string')) fail('overwriteConcepts 应为编号数组')
  const concepts = Object.fromEntries(Object.entries(body.concepts ?? {}).map(([id, concept]) => [id, validateConcept(id, concept)]))
  const seen = new Set()
  const spots = new Set()
  const cards = body.cards.map(card => {
    if (!isObject(card) || typeof card.id !== 'string' || !ID_PATTERN.test(card.id)) fail('有一张卡的编号不对')
    if (seen.has(card.id)) fail(`${card.id} 重复`)
    seen.add(card.id)
    if (typeof card.conceptId !== 'string' || !ID_PATTERN.test(card.conceptId)) fail(`${card.id} 没写用哪个共用条目`)
    if (typeof card.groupId !== 'string' || !GROUP_ID_PATTERN.test(card.groupId)) fail(`${card.id} 题组不对`)
    if (!READING_CARD_LEAF_KINDS.includes(card.leafKind)) fail(`${card.id} 位置类型 ${card.leafKind} 不认识`)
    if (typeof card.textHash !== 'string' || !HASH_PATTERN.test(card.textHash)) fail(`${card.id} 段落指纹不对`)
    if (card.sentenceHash !== undefined && (typeof card.sentenceHash !== 'string' || !HASH_PATTERN.test(card.sentenceHash))) fail(`${card.id} 句子指纹不对`)
    if (!Number.isSafeInteger(card.nth) || card.nth < 0 || card.nth > 200) fail(`${card.id} 第几次出现不对`)
    const questionNo = card.questionNo ?? null
    if (questionNo !== null && (!Number.isSafeInteger(questionNo) || questionNo < 1 || questionNo > 200)) fail(`${card.id} 题号不对`)
    if (typeof card.testsThis !== 'boolean') fail(`${card.id} testsThis 应为 true 或 false`)
    if (card.testsThis && questionNo === null) fail(`${card.id} 说考的就是它，却没写哪道题`)
    const clean = {
      id: card.id, conceptId: card.conceptId, groupId: card.groupId, leafKind: card.leafKind, textHash: card.textHash,
      ...(card.sentenceHash ? { sentenceHash: card.sentenceHash } : {}),
      anchor: text(card.anchor, `${card.id} 词组`, 300), nth: card.nth, here: text(card.here, `${card.id} 在这篇里`, 600),
      questionNo, questionLine: text(card.questionLine ?? '', `${card.id} 题目那句`, 600, { empty: true }), testsThis: card.testsThis,
    }
    if (clean.questionLine && questionNo === null) fail(`${card.id} 有题目那句，却没写哪道题`)
    const spot = JSON.stringify([clean.groupId, clean.leafKind, clean.textHash, clean.anchor, clean.nth])
    if (spots.has(spot)) fail(`${card.id} 和另一张卡标在同一处`)
    spots.add(spot)
    return clean
  })
  return { document: { schemaVersion: READING_CARDS_SCHEMA, paperId, cards }, concepts, overwrite }
}

function writeAtomic(file, text) {
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(temp, text)
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** @param {{ paperAssetsDir: string, dir: string, warn?: Function }} options */
export function createReadingCardsStore({ paperAssetsDir, dir, warn = console.warn }) {
  const conceptsFile = path.join(dir, CONCEPTS_FILE)
  const writeJson = (file, value) => writeAtomic(file, `${JSON.stringify(value)}\n`)
  const pictures = createPictures({ dir, writeAtomic, fail: (message, status) => { throw new ReadingCardsError(message, status) } })

  function readConcepts() {
    if (!existsSync(conceptsFile)) return {}
    const stored = JSON.parse(readFileSync(conceptsFile, 'utf8'))
    if (stored?.schemaVersion !== READING_CARD_CONCEPTS_SCHEMA || !isObject(stored.concepts)) throw new Error(`${CONCEPTS_FILE} 格式不对`)
    return stored.concepts
  }

  /** 整份替换一卷。共用条目：不存在就拒收；内容和已存的不同，也要在 overwriteConcepts 里点名才改（会影响别的卷）。 */
  function writePaper(paperId, body) {
    const { document, concepts, overwrite } = validateReadingCards(body, paperId)
    const stored = readConcepts()
    const changed = Object.keys(concepts).filter(id => Object.hasOwn(stored, id) && !isDeepStrictEqual(stored[id], concepts[id]))
    const refused = changed.filter(id => !overwrite.includes(id))
    if (refused.length) throw new ReadingCardsError(`共用条目和已存的不一样：${refused.join('、')}。确认要改，把编号写进 overwriteConcepts`, 409)
    const next = { ...stored, ...concepts }
    const unknown = document.cards.filter(card => !Object.hasOwn(next, card.conceptId))
    if (unknown.length) throw new ReadingCardsError(`共用条目不存在：${unknown.map(card => `${card.id} → ${card.conceptId}`).join('、')}`)
    mkdirSync(dir, { recursive: true })
    // 先写共用条目：中途断了，最多多几条没人用的，不会有卡指向空处。
    if (!isDeepStrictEqual(stored, next)) writeJson(conceptsFile, { schemaVersion: READING_CARD_CONCEPTS_SCHEMA, concepts: next })
    writeJson(path.join(dir, `${paperId}.json`), document)
    return { paperId, cards: document.cards.length, conceptsAdded: Object.keys(concepts).filter(id => !Object.hasOwn(stored, id)).length, conceptsChanged: changed.length }
  }

  /** 图的那张表坏了只是没有图，小卡照出；返回 null。 */
  function listPictures() {
    try {
      return pictures.readAll()
    } catch (error) {
      warn(`[reading-cards] 配图读不出来：${error.message}`)
      return null
    }
  }

  /**
   * 当前请求看得到这份卷时给它的小卡，出处不带；看不到、没有卡都是空数组。
   * 整卷页的答案就在 paper-asset.json 里，走同一个 publishedAssetPaths：读不到它，就不给 questionLine，
   * 考的就是它的卡不给解释，标记落在选项里的卡整张不给（选项可能就是答案）。页面在讲评打开前也不放这些标记。
   */
  function readForPaper(paperId) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new ReadingCardsError('paperId 格式不对')
    const file = path.join(dir, `${paperId}.json`)
    if (!existsSync(file)) return []
    const paths = publishedAssetPaths(paperAssetsDir, paperId)
    if (!paths) return []
    const answersReadable = existsSync(paths.assetPath)
    let document
    let concepts
    try {
      ({ document } = validateReadingCards(JSON.parse(readFileSync(file, 'utf8')), paperId))
      concepts = readConcepts()
    } catch (error) {
      warn(`[reading-cards] 忽略 ${file}：${error.message}`)
      return []
    }
    const drawn = listPictures() ?? {}
    return document.cards.flatMap(card => {
      if (!answersReadable && OPTION_LEAF_KINDS.includes(card.leafKind)) return []
      const concept = Object.hasOwn(concepts, card.conceptId) ? concepts[card.conceptId] : null
      return concept ? [viewOf(card, concept, answersReadable, Object.hasOwn(drawn, card.conceptId) ? drawn[card.conceptId] : null)] : []
    })
  }

  /** 存着的原样（含出处、共用条目编号），形状就是 PUT 的内容；没有存过返回 null。补写、换卡前留底用。 */
  function readStored(paperId) {
    if (!PAPER_ID_PATTERN.test(String(paperId || '')) || OWN_NAMES.includes(paperId)) throw new ReadingCardsError('paperId 格式不对')
    const file = path.join(dir, `${paperId}.json`)
    if (!existsSync(file)) return null
    const { document } = validateReadingCards(JSON.parse(readFileSync(file, 'utf8')), paperId)
    const stored = readConcepts()
    const used = [...new Set(document.cards.map(card => card.conceptId))].filter(id => Object.hasOwn(stored, id))
    return { ...document, concepts: Object.fromEntries(used.map(id => [id, stored[id]])) }
  }

  /** 哪些卷有小卡：{ paperId, cards, withoutSentence }，withoutSentence 是没记下那句话的张数。0 张的不列。 */
  function listPapers() {
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter(name => name.endsWith('.json') && !OWN_NAMES.includes(name.slice(0, -'.json'.length))).sort().flatMap(name => {
      const { cards } = JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
      return cards.length ? [{ paperId: name.slice(0, -'.json'.length), cards: cards.length, withoutSentence: cards.filter(card => !card.sentenceHash).length }] : []
    })
  }

  return { writePaper, readForPaper, readStored, listPapers, readConcepts,
    listPictures, writePictures: body => pictures.write(body, readConcepts()), readPicture: pictures.read }
}

/** 发给页面的一张卡。 */
export function viewOf(card, concept, answersReadable, picture = null) {
  const { conceptId: _conceptId, here, questionLine, ...place } = card
  return {
    ...place, category: concept.category, title: concept.title,
    ...(answersReadable || !card.testsThis ? { concept: concept.concept, here, ...(picture ? { picture } : {}) } : {}),
    ...(answersReadable && questionLine ? { questionLine } : {}),
  }
}
