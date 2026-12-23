// 一个词形是两个词条的变形（BUB-595）：lives 是 life 的复数，也是 live 的三单。点词时先给一个，另一个放「也可能是」。
// 正式词条里这样的词形只有 7 个（verify-paper-dictionary 核对名单，多出来的要在这里定先后）；lives、leaves 看前后的词，
// 其余 ad、ads、bases、lain、skies 照查词框的先后。
export const SHARED_FORMS = {
  lives: { noun: 'w:life', verb: 'w:live', after: ['in', 'on', 'at', 'near', 'there', 'here', 'alone'] },
  leaves: { noun: 'w:leaf', verb: 'w:leave', after: ['a', 'an', 'the', 'me', 'us', 'you', 'him', 'her', 'them', 'it', 'behind'] },
}

const words = text => new Set(text.split(' '))
// 前面是这些，后面的词只能是动词（he lives、that leaves、also lives）。
const SUBJECTS = words('he she it who that which this one everyone everybody someone somebody nobody '
  + 'also always never often still usually sometimes really just then')
// 前面是这些，后面的词是名词（our lives、of lives、the leaves）；还有所有格（people’s lives）。
const NOUN_CUES = words('a an the my your his her its our their these those some any no many few several all both more most other '
  + 'of for from into with by to about between among across without')

/**
 * before、after：选区前后紧挨着的那个词（没有就空）。返回 'noun' 或 'verb'；拿不准给名词（306 卷里名词占九成）。
 * isAdjective(word)：前一个词是形容词（longer lives in）时，后面的 in 不算动词的信号。
 */
export function sharedFormSide(form, { before = '', after = '', isAdjective = () => false } = {}) {
  const row = SHARED_FORMS[form]
  if (!row) return null
  const previous = String(before).toLowerCase().replace(/[‘’]/gu, "'")
  if (SUBJECTS.has(previous)) return 'verb'
  if (NOUN_CUES.has(previous) || /(?:'s|s')$/u.test(previous) || isAdjective(previous)) return 'noun'
  return previous && row.after.includes(String(after).toLowerCase()) ? 'verb' : 'noun'
}

/** 正文里一个位置前后紧挨着的英文词；中间隔着句号、问号这类就当没有。 */
export function neighbourWords(text, start, end) {
  return {
    before: /([A-Za-z]+(?:['’][A-Za-z]+|(?<=s)['’])?)[ \t,]*$/u.exec(text.slice(Math.max(0, start - 60), start))?.[1] ?? '',
    after: /^[ \t]*([A-Za-z]+)/u.exec(text.slice(end, end + 60))?.[1] ?? '',
  }
}
