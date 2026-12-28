// 预制的长难句分析（BUB-723）的存储与读取。
// 放法照阅读小卡：离线写好，按卷上传到侧库 <dir>/<paperId>.json，不进审卷包、不动封存清单、不进 git（含考题原句，仓库公开）。
// 位置不在这里核对：页面按卷面真正显示的文字找那一句，对不上就不出（shared/sentence-analysis/premade.mjs）。
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import { TOKENIZER_VERSION } from '../../shared/sentence-analysis/constants.mjs'
import { LONG_SENTENCES_SCHEMA, packAnalysis, sentenceKey, shownText, unpackAnalysis } from '../../shared/sentence-analysis/premade.mjs'
import { validateSentenceAnalysis } from '../../shared/sentence-analysis/validate.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
// 防误传的上限，不是每份几句的规矩：一份卷现在是 25 到 60 句。
const MAX_SENTENCES = 400
const BLANK = /__\d{1,3}__/u
// 地址里是列表接口的名字，不能当 paperId。
const OWN_NAMES = ['papers']

export class LongSentencesError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
const fail = message => { throw new LongSentencesError(`长难句分析无效：${message}`) }
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** 校验一卷的上传内容，返回只含已知字段的那一份。 */
export function validateLongSentences(body, expectedPaperId = null) {
  if (!isObject(body)) fail('不是 JSON 对象')
  if (body.schemaVersion !== LONG_SENTENCES_SCHEMA) fail(`schemaVersion 应为 ${LONG_SENTENCES_SCHEMA}`)
  // 成分的位置是按「第几个词」记的，切词的规矩换了就全错位。
  if (body.tokenizerVersion !== TOKENIZER_VERSION) fail(`tokenizerVersion 应为 ${TOKENIZER_VERSION}，切词换过就要重新生成`)
  const { paperId } = body
  if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId) || OWN_NAMES.includes(paperId)) fail('paperId 格式不对')
  if (expectedPaperId && paperId !== expectedPaperId) fail('paperId 与地址不一致')
  if (!Array.isArray(body.sentences) || body.sentences.length > MAX_SENTENCES) fail('sentences 应为数组')
  const ids = new Set()
  const keys = new Map()
  const sentences = body.sentences.map(sentence => {
    if (!isObject(sentence) || typeof sentence.id !== 'string' || !ID_PATTERN.test(sentence.id)) fail('有一句的编号不对')
    const { id, text, shown } = sentence
    if (ids.has(id)) fail(`${id} 重复`)
    ids.add(id)
    if (typeof text !== 'string' || !text || BLANK.test(text)) fail(`${id} 的句子不对，空要先填好`)
    if (shown !== undefined && (typeof shown !== 'string' || !BLANK.test(shown))) fail(`${id} 的 shown 只给带空的句子，空写成 __63__`)
    if (!isObject(sentence.analysis)) fail(`${id} 没有分析`)
    const clean = { id, text, ...(shown === undefined ? {} : { shown }), analysis: packAnalysis(sentence.analysis) }
    const key = sentenceKey(shownText(clean))
    if (keys.has(key)) fail(`${id} 和 ${keys.get(key)} 是同一句`)
    keys.set(key, id)
    const checked = validateSentenceAnalysis(unpackAnalysis(clean, { paperId, sourceRevision: '', streamId: '', start: 0, end: 0 }))
    if (!checked.ok) fail(`${id}：${checked.errors.slice(0, 3).map(error => `${error.path} ${error.message}`).join('；')}`)
    return clean
  })
  return { schemaVersion: LONG_SENTENCES_SCHEMA, tokenizerVersion: TOKENIZER_VERSION, paperId, sentences }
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
export function createLongSentencesStore({ paperAssetsDir, dir, warn = console.warn }) {
  const fileOf = paperId => {
    if (!PAPER_ID_PATTERN.test(String(paperId || '')) || OWN_NAMES.includes(paperId)) throw new LongSentencesError('paperId 格式不对')
    return path.join(dir, `${paperId}.json`)
  }

  /** 存着的原样，形状就是 PUT 的内容；没有存过返回 null。 */
  function readStored(paperId) {
    const file = fileOf(paperId)
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  }

  return {
    /** 整份替换一卷。 */
    writePaper(paperId, body) {
      const document = validateLongSentences(body, paperId)
      mkdirSync(dir, { recursive: true })
      writeAtomic(fileOf(paperId), `${JSON.stringify(document)}\n`)
      return { paperId, sentences: document.sentences.length }
    },
    readStored,
    /**
     * 当前请求看得到这份卷时给它的长难句；看不到、没有都是空数组。
     * 带空的句子写着答案。整卷页的答案就在 paper-asset.json 里：读不到它，带空的句子整句不给。
     * 逐句的校验写入时做过，这里只看切词的版本：换过切词还没重新生成时宁可不出。
     */
    readForPaper(paperId) {
      const file = fileOf(paperId)
      if (!existsSync(file)) return []
      const paths = publishedAssetPaths(paperAssetsDir, paperId)
      if (!paths) return []
      let stored
      try {
        stored = readStored(paperId)
        if (stored.schemaVersion !== LONG_SENTENCES_SCHEMA || stored.tokenizerVersion !== TOKENIZER_VERSION) throw new Error(`版本是 ${stored.schemaVersion} / ${stored.tokenizerVersion}`)
      } catch (error) {
        warn(`[long-sentences] 忽略 ${file}：${error.message}`)
        return []
      }
      return existsSync(paths.assetPath) ? stored.sentences : stored.sentences.filter(sentence => sentence.shown === undefined)
    },
    /** 哪些卷有，各几句：{ paperId, sentences, withBlanks }。0 句的不列。 */
    listPapers() {
      if (!existsSync(dir)) return []
      return readdirSync(dir).filter(name => name.endsWith('.json')).sort().flatMap(name => {
        const { paperId, sentences } = JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
        return sentences.length ? [{ paperId, sentences: sentences.length, withBlanks: sentences.filter(sentence => sentence.shown !== undefined).length }] : []
      })
    },
  }
}
