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
// 逗号、分号开头：前面的空或半句丢了（, but long-distance friendships…），怎么都不照出，见 otter.mjs、senseExamples.mjs。
export const startsMidSentence = text => /^\s*[,;，；]/u.test(String(text ?? ''))
const isCutInside = text => {
  const trimmed = String(text ?? '').trim()
  if (startsMidSentence(trimmed)) return true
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

// 完形原句一句里挖了两个以上的空（They __55__ learned that the painting they __56__ was called…），学生读不通；一个空的照用（BUB-710）。
const BLANK = /[_＿]{2,}(?:\s*\d+\s*[_＿]{2,})?/gu
export const hasManyBlanks = text => (String(text ?? '').match(BLANK)?.length ?? 0) > 1

// 句首的项目符号（● Don’t underestimate…、* Teaching Fellows…）和续写的段首标记（Paragraph 1: Inspired by…），显示时去掉，数据不动。
// 破折号是对话，不算；没有冒号的 Paragraph 2 说的是文章里的那一段，也不算。
export const LEADING_MARK = /^\s*(?:(?:[■□●○•▪▫‣◦·*★☆☑✓✔◆◇➢]|-(?=\s)|[Pp]ara(?:graph)?\.?\s*\d\s*[:：])\s*)+/u

// 七选五句首的空（__38__ For fans, styling them…）是前面整整一句，不属于这句话：取例句、读词条例句时去掉，连同前面的圆点。返回要去掉几个码点。
// 只认七选五：完形、语法填空句首的空（__53__ I left early）是这句话的一部分。
const LEADING_BLANK = /^\s*(?:[■□●○•▪▫‣◦]\s*)*[_＿]{2,}(?:\s*\d+\s*[_＿]{2,})?\s*(?=[“"‘'(（]?\p{Lu})/u
export const leadingBlankLength = (text, groupId) => (/seven-choices/u.test(groupId ?? '') ? [...(LEADING_BLANK.exec(text)?.[0] ?? '')].length : 0)

// 目标词就是要填的那个空：语法填空括号里的提示词（__56__ (begin) computer classes），那里给的是原形，不是句子里的词，
// 不能当例句。括号里不止这一个词的（__39__ (especially applicable in an urban setting)）是正文，照用。start、end 是句内码点。
export function isBlankPrompt(text, start, end) {
  const points = [...text]
  return /[_＿]{2,}\s*[(（]\s*$/u.test(points.slice(0, start).join('')) && /^\s*[)）]/u.test(points.slice(end).join(''))
}

// 排得上第一句的：正文里的完整句，最多一个空。选项里的多是短语（His acting talent.），不算。
export const isReadableSentence = (item, { textOf, isOption }) => !isOption(item) && !isHalfSentence(textOf(item)) && !hasManyBlanks(textOf(item))

/** 半截句、多空句让位给读得通的完整句，词条例句和从侧库补的例句共用；只有它们时照出。textOf、isOption 说明怎么从一条里取句子、怎么认出它来自选项。 */
export function readableExamples(items, { textOf, isOption }) {
  const finished = items.filter(item => !isUnfinished(textOf(item)))
  const shown = finished.length ? finished : items
  // 选项短语不能顶掉正文的句子：正文里有更好的才换，第一句由它接上。
  const yieldTo = (list, poor, body) => {
    if (!body) return list
    const kept = list.filter(item => !poor(textOf(item)))
    return kept[0] === list[0] ? kept : [body, ...kept.filter(item => item !== body)]
  }
  const whole = yieldTo(shown, isHalfSentence, shown.find(item => !isOption(item) && !isHalfSentence(textOf(item))))
  return yieldTo(whole, hasManyBlanks, whole.find(item => isReadableSentence(item, { textOf, isOption })))
}
