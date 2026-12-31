import { capitalisedMidSentence } from './wordToken.mjs'

// 一个词形是两个词条的变形（BUB-595）：lives 是 life 的复数，也是 live 的三单。点词时先给一个，另一个放「也可能是」。
// 正式词条里这样的词形不多（verify-paper-dictionary 核对名单，多出来的要在这里定先后）：lives、leaves、analyses、diagnoses
// 看前后的词；bathed 这一组卷子里都是 bathe（沐浴），固定先给它；其余 ad、ads、bases、sunburnt 照查词框的先后。
const DETERMINERS = ['a', 'an', 'the', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'this', 'these', 'it', 'them', 'him', 'how', 'what', 'whether']
export const SHARED_FORMS = {
  lives: { noun: 'w:life', verb: 'w:live', after: ['in', 'on', 'at', 'near', 'there', 'here', 'alone', 'with'] },
  leaves: { noun: 'w:leaf', verb: 'w:leave', after: ['a', 'an', 'the', 'me', 'us', 'you', 'him', 'her', 'them', 'it', 'behind'] },
  analyses: { noun: 'w:analysis', verb: 'w:analyse', after: DETERMINERS },
  diagnoses: { noun: 'w:diagnosis', verb: 'w:diagnose', after: DETERMINERS },
  bathed: { first: 'w:bathe' },
  bathes: { first: 'w:bathe' },
  bathing: { first: 'w:bathe' },
}

const words = text => new Set(text.split(' '))
// 前面是这些，后面的词只能是动词（he lives、that leaves、also lives）。
const SUBJECTS = words('he she it who that which this one everyone everybody someone somebody nobody '
  + 'also always never often still usually sometimes really just then')
// 前面是这些，后面的词是名词（our lives、of lives、the leaves）；还有所有格（people’s lives）。
const NOUN_CUES = words('a an the my your his her its our their these those some any no many few several all both more most other own daily everyday '
  + 'of for from into with by to about between among across without')
// 动词 + lives：lives 是宾语（save lives in Africa、change lives with music），后面的 in、with 不算动词的信号。
const TAKES_LIVES = words('save saves saved saving change changes changed changing improve improves improved improving '
  + 'transform transforms transformed transforming lose loses lost losing live living lead leads led leading risk risked risking '
  + 'enrich enriched enriching touch touched touching shape shaped shaping cost costs')
// 大写的形容词：国籍、族裔（American lives、Black lives）。能当形容词的人名（Mark、Frank）不在内。
const NATION = /(?:an|ese|ish|ic|i)$|^(?:western|eastern|northern|southern|native|muslim|thai|filipino|black|white|french|dutch|greek|swiss|welsh|czech|arab|maori)$/u
// 词典里没有词条的国籍、族裔词。
const NATIONS = words('afghan palestinian ukrainian israeli iraqi iranian syrian lebanese pakistani bangladeshi nepali muslim jewish')
// 大写但不是主语的时间词（In October leaves fall）。
const TIMES = words('january february march april may june july august september october november december '
  + 'monday tuesday wednesday thursday friday saturday sunday spring summer autumn fall winter')

/**
 * before、after：选区前后紧挨着的那个词（没有就空）。返回 'noun' 或 'verb'；拿不准给名词（306 卷里名词占九成）。
 * isAdjective(word)：前一个词是形容词（longer lives in）时，后面的 in 不算动词的信号。
 * 前一个词是人名（Tom lives with、my friend Grace leaves）时按动词：beforeIsName 是句中大写；句首的大写词看 isKnown(word)，
 * 词典里没有的才当人名，Saving lives、Green leaves 仍是名词。中间有逗号（In Canada, leaves）、国籍族裔的形容词
 * （American lives）和月份星期都不算人名。
 */
export function sharedFormSide(form, { before = '', after = '', beforeIsName = false, comma = false, isAdjective = () => false, canDescribe = () => false, isKnown = () => true } = {}) {
  const row = SHARED_FORMS[form]
  if (!row?.noun) return null
  const previous = String(before).toLowerCase().replace(/[‘’]/gu, "'")
  if (SUBJECTS.has(previous)) return 'verb'
  // 国籍词只是不当人名，后面的词照样看：saved American lives 是名词，The American lives in Paris 是动词。
  const describes = NATIONS.has(previous) || (NATION.test(previous) && canDescribe(previous))
  // 句中大写的 Frank、Mark 是人名，不当形容词。
  if (NOUN_CUES.has(previous) || /(?:'s|s')$/u.test(previous) || (!beforeIsName && isAdjective(previous))) return 'noun'
  if (form === 'lives' && TAKES_LIVES.has(previous)) return 'noun'
  // 句首的 Withered leaves 不在词典里，看词尾是分词，不是人名；词尾前不到四个字母的（Fred、Ahmed）还当人名。
  const known = isKnown(previous) || /^.{4,}(?:ed|ing)$/u.test(previous)
  if (!comma && !TIMES.has(previous) && !describes
    && (beforeIsName || (/^\p{Lu}\p{Ll}/u.test(before) && !known))) return 'verb'
  return previous && row.after.includes(String(after).toLowerCase()) ? 'verb' : 'noun'
}

/** 正文里一个位置前后紧挨着的英文词；中间隔着句号、问号这类就当没有。 */
export function neighbourWords(text, start, end) {
  const found = /(\p{Script=Latin}+(?:['’]\p{Script=Latin}+|(?<=s)['’])?)([ \t,]*)$/u.exec(text.slice(Math.max(0, start - 60), start))
  const at = found ? start - found[0].length : 0
  return {
    before: found?.[1] ?? '',
    comma: Boolean(found?.[2].includes(',')),
    // 词自己也大写就是标题（When Will Fall Leaves Peak），前一个词的大写不说明是人名。
    beforeIsName: Boolean(found) && /[a-z]/u.test(text[start] ?? '') && capitalisedMidSentence(text, at, at + found[1].length),
    after: /^[ \t]*([A-Za-z]+)/u.exec(text.slice(end, end + 60))?.[1] ?? '',
  }
}
