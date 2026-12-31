// 卡面和选项上的短释义：词典释义的前两项。构建词书（scripts/word-books）和复习接口（server/word-review）共用。
// scripts/word-books/align-lib.mjs 的 splitGloss 是给比对用的，会删掉「……」和括号，不能拿来给人看：
// 「以……为基础」会成「以为基础」，「在（船、飞机、火车等）上」会成「在上」（BUB-698，2026-12-24：209 张卡丢「……」，558 张丢括号）。

const OPEN = new Set(['（', '(', '〔', '['])
const CLOSE = new Set(['）', ')', '〕', ']'])
const SEPARATOR = /[；;，,、/]/u
// 讲用法和归类的括号，不是意思的一部分。
const USAGE = /用于|用在|常用|常与|后接|指|强调|加强|语气|称呼|总称|宾格|单位|体裁|学科|构成|表示|回应/u
const SHORT_NOTE = 6
// 整项都在讲用法的（「百分之……，跟在数字后面」的后半句）不是意思。「跟在……后面」是意思，「用于擦拭的布」也是。
const USAGE_ITEM = /^(?:用于|用在|跟在|后接|后跟|常与)[^…]*(?:前|后|前面|后面|连用)$/u

/** 按分隔号切开，括号里的不切。 */
function items(text) {
  const result = ['']
  let depth = 0
  for (const char of text) {
    if (OPEN.has(char)) depth += 1
    if (depth === 0 && SEPARATOR.test(char)) result.push('')
    else result[result.length - 1] += char
    if (CLOSE.has(char)) depth = Math.max(0, depth - 1)
  }
  return result.map((item) => item.trim()).filter(Boolean)
}

/**
 * 一项里留哪些括号：夹在中间的（去掉读不通）和 6 个字以内讲范围的留下；讲用法的、长的去掉（完整释义里都有）。
 * 带英文的一律去掉：里面常是词头自己（「先进的（advanced）」），放在选项里等于给了答案。
 */
function withNeededNotes(item) {
  return item.replace(/（[^）]*）|\([^)]*\)|〔[^〕]*〕|\[[^\]]*\]/gu, (note, at) => {
    const inner = note.slice(1, -1).trim()
    const inside = at > 0 && at + note.length < item.length
    const needed = !/[a-z]/iu.test(inner) && (inside || (inner.length <= SHORT_NOTE && !USAGE.test(inner)))
    return needed ? `（${inner}）` : ''
  }).trim()
}

export function shortGloss(gloss) {
  const text = String(gloss ?? '').replace(/…+|\.{3,}/gu, '……').trim()
  // 只有括号的释义（「（构成疑问或否定）」）去掉就空了，照原样给。
  const kept = items(text).map((item) => withNeededNotes(item).replace(/[\s.。]/gu, ''))
    .filter((item, i) => item && (i === 0 || !USAGE_ITEM.test(item)))
  return kept.slice(0, 2).join('；') || text
}
