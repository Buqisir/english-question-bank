// 预制的长难句分析（BUB-723）：离线写好、按卷上传，页面打开卷子时一次取回，开卡不调模型。
// 离线脚本、服务器和整卷页用同一个文件，所以存的样子和对位的办法一定一致。
// 句子认的是文字：只留字母和数字、不分大小写。返修多半只改引号、破折号和空格，用词没变就算同一句；
// 用词变了就对不上，那一句不出标记，不去猜（missing 里能看到）。
// 这个文件浏览器也用，不要引 node 模块。
import { SCHEMA_VERSION, TOKENIZER_VERSION } from './constants.mjs'
import { tokenizeSentence } from './tokenize.mjs'

export const LONG_SENTENCES_SCHEMA = 'eqb-long-sentences-v1'

/** 存盘的那几样：词是按整句现切的，来源跟着卷面走，都不存。 */
const STORED_FIELDS = ['rootClauseIds', 'units', 'relations', 'restores', 'translation', 'crux', 'gaps']

export function packAnalysis(analysis) {
  return Object.fromEntries(STORED_FIELDS.filter(field => analysis[field] !== undefined).map(field => [field, analysis[field]]))
}

/** 还原成分析卡认的形状。source 里的起止是卷面上的位置；带空的句子，卷面上是题号，这里是填好的整句。 */
export function unpackAnalysis(sentence, source) {
  return {
    schemaVersion: SCHEMA_VERSION,
    tokenizerVersion: TOKENIZER_VERSION,
    source: { ...source, sentenceText: sentence.text },
    producer: { kind: 'fixture', id: 'premade' },
    status: 'ok',
    tokens: tokenizeSentence(sentence.text),
    ...sentence.analysis,
  }
}

const LEAF_KINDS = ['paragraph', 'table-cell']
/** 比这还短的字母串，在一段里碰巧相同的机会太大。 */
export const MIN_KEY = 12
const LETTER = /[\p{L}\p{N}]/u

/** 一段文字里的字母和数字，和每一个在原文里的位置。 */
function lettersOf(text) {
  const at = []
  let letters = ''
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index))
    if (LETTER.test(char)) {
      // 小写以后可能变长（İ）：多出来的也指回同一个字。
      for (const lower of char.toLowerCase()) {
        letters += lower
        for (let unit = 0; unit < lower.length; unit += 1) at.push([index, index + char.length])
      }
    }
    index += char.length
  }
  return { letters, at }
}

export const sentenceKey = text => lettersOf(text.normalize('NFC')).letters

/** 卷面上那一句的样子：带空的句子写成「__63__」，卷面上只印题号。 */
export const shownText = sentence => sentence.shown ?? sentence.text

/**
 * 每一句在卷面的位置：{ sentence, streamId, groupId, kind, leafId, leafStart, start, end }（stream 内 UTF-16，含收尾的标点）。
 * 一句在卷里出现两次只标第一处；对不上的进 missing。
 */
export function locateLongSentences(source, sentences) {
  const leaves = source.streams.flatMap(stream => (stream.groupId ? stream.leaves
    .filter(leaf => LEAF_KINDS.includes(leaf.kind))
    .map(leaf => ({ stream, leaf, text: stream.text.slice(leaf.start, leaf.end) })) : []))
  const known = new Map()
  const lettersAt = (text) => {
    if (!known.has(text)) known.set(text, lettersOf(text))
    return known.get(text)
  }
  const placed = []
  const missing = []
  for (const sentence of sentences) {
    const shown = shownText(sentence)
    const key = sentenceKey(shown)
    const hit = key.length < MIN_KEY ? null : find(key)
    if (!hit) { missing.push(sentence); continue }
    const { stream, leaf, text, from, to } = hit
    const head = /^[^\p{L}\p{N}\s]*/u.exec(shown.trimStart())[0]
    const tail = /[^\p{L}\p{N}\s]*$/u.exec(shown.trimEnd())[0]
    let start = from
    while (start > 0 && from - start < head.length && !/[\p{L}\p{N}\s]/u.test(text[start - 1])) start -= 1
    let end = to
    while (end < text.length && end - to < tail.length && !/[\p{L}\p{N}\s]/u.test(text[end])) end += 1
    placed.push({ sentence, streamId: stream.streamId, groupId: stream.groupId, kind: leaf.kind, leafId: leaf.id, leafStart: leaf.start,
      start: leaf.start + start, end: leaf.start + end })
  }
  placed.sort((one, other) => source.streams.findIndex(stream => stream.streamId === one.streamId)
    - source.streams.findIndex(stream => stream.streamId === other.streamId) || one.start - other.start)
  return { placed, missing }

  function find(key) {
    for (const { stream, leaf, text } of leaves) {
      const { letters, at } = lettersAt(text)
      for (let index = letters.indexOf(key); index >= 0; index = letters.indexOf(key, index + 1)) {
        const from = at[index][0]
        const to = at[index + key.length - 1][1]
        // 两头都得在词的边上。
        if ((from === 0 || !LETTER.test(text[from - 1])) && (to === text.length || !LETTER.test(text[to]))) return { stream, leaf, text, from, to }
      }
    }
    return null
  }
}
