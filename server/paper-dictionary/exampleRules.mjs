// 哪些句子能当例句：词条例句（otter.mjs）、从侧库补的例句（senseExamples.mjs）共用这一份。

// 题干（含听力设问）不是学生读到的正文，例句不出（规划 12-10 口径，切读路径后 12-16 补到 git 例句）：定位只有
// questionId、没有选项的那句就是题干。词条文件里 27683 句有 758 句是这种（584 个词条）。去掉后这个义项没有例句的，
// 词条页照常请 sense-examples 从侧库补一句，侧库那边也不取题干。
export const isStemExample = example => Boolean(example?.source?.locator?.questionId) && example.source.locator.option === undefined

// 半截句：不短于 HALF_SENTENCE_WORDS 个词、结尾却没有句号、问号、叹号、省略号或引号（多半是版面断开的，BUB-566）。
// 有别的句子就不拿它当例句；一个义项只有它时照出。短语、标题这类短的不算。冒号结尾是引出下文，也算半截。
// 小写开头又有句末标点的、六个词以上括号不成对的，也是从中间切开的（BUB-572）。
export const HALF_SENTENCE_WORDS = 6
const isUnfinished = text => {
  const trimmed = String(text ?? '').trim()
  return trimmed.split(/\s+/u).length >= HALF_SENTENCE_WORDS && !/[.?!…。？！"'”’][)\]）】\s]*$/u.test(trimmed)
}
// 小写开头又有句末标点，是从一句话中间切开的后半截（she asked back.）；选项里的短语没有句末标点，不算。iPhone、x-rays 照常。
// 括号不成对：切在括号里面。编号「1)」「A）」不算。
const LIST_MARK = /(?<![(（\p{L}\d])(?:\p{L}|\d{1,2})[)）]/gu
const parensPaired = text => (text.match(/[(（]/gu)?.length ?? 0) === (text.match(/[)）]/gu)?.length ?? 0)
const isCutInside = text => {
  const trimmed = String(text ?? '').trim()
  if (/^\p{Ll}(?![\p{Lu}\-)）])/u.test(trimmed)) return /[.?!…。？！"'”’][)\]）】\s]*$/u.test(trimmed)
  return trimmed.split(/\s+/u).length >= HALF_SENTENCE_WORDS && !parensPaired(trimmed) && !parensPaired(trimmed.replace(LIST_MARK, ''))
}
export const isHalfSentence = text => isUnfinished(text) || isCutInside(text)

// 短文改错的原句是故意写错的，学生会当成对的学：词条页、快卡、原形一节、从侧库补的句子一律不拿它当例句；
// 「在卷子里」的清单照列。
export const isErrorCorrectionGroup = groupId => /error-correction/u.test(groupId ?? '')

// 切句把 Mr. / Mrs. / Dr. 和人名缩写（J. K.）后面的点当成句号，一句断成两截（Mrs. | Meredith heard of John's idea）。
// 词条文件里的例句没有这种，出现索引里有。切句修好以前，这两截都不当例句。before、after 是这句前后的正文。
// 单个大写字母加点，只有像人名时才算（George W. | Bush、by J. | K. Rowling、by J. | Smith）；vitamin C.、than I. 是正常句末。
const TITLE_END = /(?<![\p{L}\p{M}])(?:Mr|Mrs|Ms|Dr|Prof|St|Mt|Jr|Sr)\.\s*$/u
const NAME_BEFORE_INITIAL = /(?:(?<![\p{L}\p{M}])\p{Lu}(?:\.|[\p{L}’'-]+)|(?<!\p{L})(?:by|with|named|called))\s+\p{Lu}\.\s*$/u
const INITIAL_END = /(?<![\p{L}\p{M}])\p{Lu}\.\s*$/u
const INITIAL_START = /^\s*\p{Lu}\./u
const isCutBetween = (left, right) => TITLE_END.test(left) || NAME_BEFORE_INITIAL.test(left) || (INITIAL_END.test(left) && INITIAL_START.test(right))
export const isCutAtTitle = (text, before = '', after = '') => isCutBetween(before, text) || isCutBetween(text, after)

// 片名、书名、店名里的词（Project Wild Thing）说明不了词义：从侧库补的句子不用。看的是这个词和紧挨着的词都大写开头；
// 句子第一个词本来就大写，不作数。start、end 是句内码点。
const CAPITAL = /^[^\p{L}]*\p{Lu}\p{L}/u
export function isInsideName(text, start, end) {
  const points = [...text]
  if (!/^\p{Lu}/u.test(points[start] ?? '')) return false
  const before = points.slice(0, start).join('').trimEnd()
  const after = points.slice(end).join('')
  const previous = before.split(/\s+/u).filter(Boolean)
  if (!previous.length || /[.?!…:“”"—–-]$/u.test(before)) return false
  return /^\s+\p{Lu}\p{L}/u.test(after) || (previous.length > 1 && CAPITAL.test(previous.at(-1)) && !/[,;)]$/u.test(before))
}

/** 半截句让位给完整句，词条例句和从侧库补的例句共用。textOf、isOption 说明怎么从一条里取句子、怎么认出它来自选项。 */
export function withoutHalfSentences(items, { textOf, isOption }) {
  const finished = items.filter(item => !isUnfinished(textOf(item)))
  const shown = finished.length ? finished : items
  // 选项里的多是短语（His acting talent.），不能顶掉切开的半句：正文里有完整句才换，第一句由它接上。
  const whole = shown.filter(item => !isHalfSentence(textOf(item)))
  const body = whole.find(item => !isOption(item))
  if (!body) return shown
  return whole[0] === shown[0] ? whole : [body, ...whole.filter(item => item !== body)]
}
