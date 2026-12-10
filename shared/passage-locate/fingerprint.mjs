// 贴一段英文找原卷（F1，2026-12-10）：建库和查询共用的归一化与片段指纹。
//
// 词级 winnowing（Schleimer、Wilkerson、Aiken 2003，MOSS / copydetect 同一算法）：
// 连续 K 个词算一个片段哈希，每 W 个相邻哈希取最小的一个当指纹。两段文字只要有
// K + W - 1 = 8 个词连续相同，就一定共享至少一个指纹，正好对上「超过 8 个英文词才走这条路」。
// 归一化改了要升 PASSAGE_LOCATE_NORMALIZER_VERSION：侧库按版本整库重建。

export const PASSAGE_LOCATE_NORMALIZER_VERSION = 'pl-norm-v1'
export const SHINGLE_WORDS = 5
export const WINNOW_WINDOW = 4
/** 输入里至少这么多英文词才走「找原卷」；少于这个仍走原来的找题。 */
export const PASSAGE_LOCATE_MIN_WORDS = 8
/** 查询最多读这么多字符（接口也按这个截）。 */
export const PASSAGE_LOCATE_MAX_CHARS = 2000

const WORD = /[a-z]+(?:'[a-z]+)*/gu

// 括号里的短英文提示词（语法填空的「(hold)」）和中文注释（「(使绕道)」）。两边都删，
// 老师贴的填好答案版本里没有提示词，也不会因此对不上。
const HINT = /[(（]\s*(?:[a-z][a-z'\s-]{0,30}|[^()（）a-z]{1,20})\s*[)）]/gu

// 逐字归一化并记下每个输出字符来自原文哪一位，这样 NFKC 改了长度（「…」→「...」）也能把命中词
// 对回原文位置。
function fold(text) {
  const raw = String(text ?? '')
  let out = ''
  const origin = []
  for (let index = 0; index < raw.length; index++) {
    const code = raw.codePointAt(index)
    if (code < 0x80) {
      out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : raw[index]
      origin.push(index)
      continue
    }
    let mapped = String.fromCodePoint(code).normalize('NFKC').toLowerCase()
    if (/^[\u2018\u2019\u02bc\u0060\u00b4]$/u.test(mapped)) mapped = "'"
    out += mapped
    for (let at = 0; at < mapped.length; at++) origin.push(index)
    if (code > 0xffff) index++
  }
  origin.push(raw.length)
  return { text: out.replace(HINT, match => ' '.repeat(match.length)), origin }
}

/** 英文词及其在原文里的位置（UTF-16 下标，end 不含）。数字、下划线空位、题号、标点、中文都不算词。 */
export function tokenize(text) {
  const { text: folded, origin } = fold(text)
  const tokens = []
  for (const match of folded.matchAll(WORD)) {
    const end = match.index + match[0].length
    tokens.push({ word: match[0], start: origin[match.index], end: origin[end - 1] + 1 })
  }
  return tokens
}

export function words(text) {
  return tokenize(text).map(token => token.word)
}

export function countEnglishWords(text) {
  return tokenize(String(text ?? '').slice(0, PASSAGE_LOCATE_MAX_CHARS)).length
}

export function isPassageLocateQuery(text) {
  return countEnglishWords(text) >= PASSAGE_LOCATE_MIN_WORDS
}

// 32 位 FNV-1a，SQLite INTEGER 直接存。碰撞只会多召回候选，精排按词逐个核对。
function fnv1a(text) {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash | 0
}

/** 每个起点一个片段哈希；词数不足 K 时整段算一个。 */
export function shingleHashes(wordList, k = SHINGLE_WORDS) {
  if (!wordList.length) return []
  if (wordList.length < k) return [fnv1a(wordList.join(' '))]
  const hashes = new Array(wordList.length - k + 1)
  for (let at = 0; at + k <= wordList.length; at++) hashes[at] = fnv1a(wordList.slice(at, at + k).join(' '))
  return hashes
}

/** winnowing：每个窗口取最小哈希（并列取最右），连续窗口选中同一个位置只记一次。 */
export function winnow(hashes, w = WINNOW_WINDOW) {
  if (hashes.length <= w) return hashes.length ? [Math.min(...hashes)] : []
  const picked = new Set()
  let last = -1
  for (let start = 0; start + w <= hashes.length; start++) {
    let best = start
    for (let at = start + 1; at < start + w; at++) if (hashes[at] <= hashes[best]) best = at
    if (best !== last) {
      picked.add(hashes[best])
      last = best
    }
  }
  return [...picked]
}
