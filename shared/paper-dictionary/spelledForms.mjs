// 词条里没列、按写法就能认出是同一个词的两类写法（BUB-596，指导验收 12-23）。匹配器、查词、超纲判断共用这一份。
//   -ing 名词的复数：writings、crossings、openings 归到有 writing 这个变形的词条（和 writing 一样归 write）。
//   重音符号：cafe 归 café，résumé 归 resume。卷里两种写法都有，老师打字多半不带重音。
// 都是没人认领才用：词条自己的词头、写法、变形先算（buildings、lodging）。

// 复数另有意思、和单数的 -ing 不是一回事的，不归过去（proceedings 会议；诉讼，不是 proceed 的「继续」）。
export const PLURAL_ONLY_ING = new Set(('bearings boardings borings cowings doings dressings fannings filings fittings fixings goings headings holdings '
  + 'leavings linings livings makings mountings proceedings shavings sidings skirtings standings surroundings tailings takings tidings trappings '
  + 'trimmings wellings winnings workings').split(' '))
// 去掉重音就成了另一个词的（lamé 不是 lame）。
const ACCENT_MATTERS = new Set(['lamé', 'maté', 'saké', 'pâté', 'rosé', 'exposé'])
// 长音符、抑扬符 ˇ 是拼音声调（hěn、wǒ、mǎ），英语借词不用。
const PINYIN_TONE = /[\u0304\u030c]/u

/** 去掉重音后的写法；没有重音，或去掉就不是这个词的（拼音、lamé、三个字母以内的）返回 null。 */
export function withoutAccents(word) {
  if (!/[^\u0000-\u007f]/u.test(word ?? '')) return null
  const lower = String(word).normalize('NFC').toLowerCase()
  if (ACCENT_MATTERS.has(lower.replace(/'?s$/u, ''))) return null
  const split = String(word).normalize('NFD')
  if (PINYIN_TONE.test(split)) return null
  const plain = split.replace(/\p{M}/gu, '')
  return plain.length < split.length && plain.length > 3 ? plain : null
}

/** 一个单词词条按写法多认的词形。 */
export function spelledForms({ headword, variants = [], forms = [] }) {
  const listed = [headword, ...variants, ...forms.map(({ form }) => form)]
  const plurals = forms.filter(({ form, tags = [] }) => tags.includes('present') && tags.includes('participle') && /^[a-z]+ing$/iu.test(form))
    .map(({ form }) => `${form}s`).filter(form => !PLURAL_ONLY_ING.has(form.toLowerCase()))
  return [...new Set([...plurals, ...listed.map(withoutAccents).filter(Boolean)])].filter(form => !listed.includes(form))
}
