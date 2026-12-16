// 带连字符的数词（BUB-518 补）：twenty-one、twenty-first、one-tenth、two-thirds、three-quarters。
// 这类词能无限组合，不进预制表，按规则现算：部件 + 中文读法。词典里没有词条、拆词表里也没有时才用。
const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
const TENS = { twenty: 2, thirty: 3, forty: 4, fifty: 5, sixty: 6, seventy: 7, eighty: 8, ninety: 9 }
const TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const ORDINAL_ONES = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth']
const ORDINAL_TEENS = ['tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth',
  'eighteenth', 'nineteenth']
const ORDINAL_TENS = { twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80,
  ninetieth: 90, hundredth: 100, thousandth: 1000 }
const ZH = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']

/** 1–1000 → 中文（二十一、一百、一千）。 */
export function chineseNumber(n) {
  if (n === 1000) return '一千'
  if (n === 100) return '一百'
  if (n < 10) return ZH[n]
  const tens = Math.floor(n / 10)
  return `${tens === 1 ? '' : ZH[tens]}十${n % 10 ? ZH[n % 10] : ''}`
}

const cardinal = word => {
  const one = ONES.indexOf(word)
  if (one > 0) return one
  const teen = TEENS.indexOf(word)
  if (teen >= 0) return 10 + teen
  return TENS[word] ? TENS[word] * 10 : null
}
// 分母：third(s) → 3、quarter(s) → 4、half/halves → 2；first、second 不当分母。
const denominator = word => {
  const singular = word === 'halves' ? 'half' : word.replace(/s$/u, '')
  if (singular === 'half') return { n: 2, singular }
  if (singular === 'quarter') return { n: 4, singular }
  const one = ORDINAL_ONES.indexOf(singular)
  if (one >= 3) return { n: one, singular }
  const teen = ORDINAL_TEENS.indexOf(singular)
  if (teen >= 0) return { n: 10 + teen, singular }
  return ORDINAL_TENS[singular] ? { n: ORDINAL_TENS[singular], singular } : null
}

/**
 * numberCompound('one-tenth') → { parts: ['one', 'tenth'], senses: [{ pos: 'num.', zh: '十分之一' }] }，不是数词组合时 null。
 */
export function numberCompound(word) {
  const pieces = String(word ?? '').toLowerCase().split('-')
  if (pieces.length !== 2) return null
  const [head, tail] = pieces
  if (TENS[head]) {
    const one = ONES.indexOf(tail)
    if (one > 0) return { parts: pieces, senses: [{ pos: 'num.', zh: chineseNumber(TENS[head] * 10 + one) }] }
    const ordinal = ORDINAL_ONES.indexOf(tail)
    if (ordinal > 0) return { parts: pieces, senses: [{ pos: 'num.', zh: `第${chineseNumber(TENS[head] * 10 + ordinal)}` }] }
  }
  const top = head === 'a' ? 1 : cardinal(head)
  const bottom = denominator(tail)
  if (!top || !bottom || top >= bottom.n) return null
  // 分子是一时分母不能是复数（one-thirds 不收）；two-third 常见于 a two-third majority，照收。
  if (top === 1 && tail !== bottom.singular) return null
  // 百分之一、千分之三，不说「一百分之一」。
  const under = bottom.n === 100 ? '百' : bottom.n === 1000 ? '千' : chineseNumber(bottom.n)
  return { parts: pieces, senses: [{ pos: 'num.', zh: `${under}分之${chineseNumber(top)}` }] }
}
