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

// 数量 + 单位（BUB-518 补，规划线程 12-16）：68-year-old、three-year-old、two-week、five-minute、sixth-floor、21st-century。
const UNITS = { year: '年', month: '个月', week: '周', day: '天', night: '晚', hour: '小时', minute: '分钟', second: '秒', mile: '英里',
  meter: '米', metre: '米', kilometer: '公里', kilometre: '公里', foot: '英尺', inch: '英寸', page: '页' }
const ORDINAL_UNITS = { floor: n => `${n}楼的`, grade: n => `${n}年级的`, century: n => `${n}世纪的` }
const twoAs = (n, text) => n === 2 ? '两' : text

/** 'twenty-five'、'68'、'three' → 数值和中文；不是就 null。 */
function quantity(pieces) {
  if (pieces.length === 1 && /^\d{1,4}$/u.test(pieces[0])) return { n: Number(pieces[0]), zh: pieces[0] }
  if (pieces.length === 1) {
    const n = cardinal(pieces[0])
    return n ? { n, zh: twoAs(n, chineseNumber(n)) } : null
  }
  if (pieces.length === 2 && TENS[pieces[0]] && ONES.indexOf(pieces[1]) > 0) {
    const n = TENS[pieces[0]] * 10 + ONES.indexOf(pieces[1])
    return { n, zh: chineseNumber(n) }
  }
  return null
}
/** 'sixth'、'21st' → 序数值；不是就 null。 */
function ordinal(piece) {
  const digits = piece.match(/^(\d{1,4})(?:st|nd|rd|th)$/u)
  if (digits) return { n: Number(digits[1]), zh: digits[1] }
  const one = ORDINAL_ONES.indexOf(piece)
  if (one > 0) return { n: one, zh: ZH[one] }
  const teen = ORDINAL_TEENS.indexOf(piece)
  if (teen >= 0) return { n: 10 + teen, zh: chineseNumber(10 + teen) }
  return null
}

/**
 * measureCompound('three-year-old') → { parts, senses: [{ pos: 'adj.', zh: '三岁的' }] }；不是数量词组合时 null。
 */
export function measureCompound(word) {
  const pieces = String(word ?? '').toLowerCase().split('-')
  if (pieces.length < 2) return null
  // 序数 + 名词：sixth-floor 六楼的、21st-century 21世纪的
  if (pieces.length === 2 && ORDINAL_UNITS[pieces[1]]) {
    const n = ordinal(pieces[0])
    if (n) return { parts: pieces, senses: [{ pos: 'adj.', zh: ORDINAL_UNITS[pieces[1]](n.zh) }] }
  }
  // 数量 + 单位（+ old / olds）
  let tail = pieces.length
  let old = null
  if (pieces.at(-1) === 'old' || pieces.at(-1) === 'olds') { old = pieces.at(-1); tail -= 1 }
  const unitWord = pieces[tail - 1]
  const unit = unitWord?.replace(/s$/u, '')
  if (!UNITS[unit] || unitWord !== unit && !old) return null
  const amount = quantity(pieces.slice(0, tail - 1))
  if (!amount) return null
  if (old) {
    if (unit !== 'year' && unit !== 'month' && unit !== 'week' && unit !== 'day') return null
    const age = unit === 'year' ? `${amount.zh}岁` : `${amount.zh}${UNITS[unit]}大`
    return { parts: pieces, senses: [old === 'olds' ? { pos: 'n.', zh: `${age}的人` } : { pos: 'adj.', zh: `${age}的` }] }
  }
  return { parts: pieces, senses: [{ pos: 'adj.', zh: `${amount.zh}${UNITS[unit]}的` }] }
}

const TENS_WORDS = Object.keys(TENS)
const ordinalWord = n => {
  if (n < 10) return ORDINAL_ONES[n]
  if (n < 20) return ORDINAL_TEENS[n - 10]
  if (n > 100) return null
  if (n % 10 === 0) return Object.keys(ORDINAL_TENS).find(word => ORDINAL_TENS[word] === n)
  return `${TENS_WORDS[Math.floor(n / 10) - 2]}-${ORDINAL_ONES[n % 10]}`
}

/** 数字写的序数词和年代（BUB-595 收尾）：'20th' → 第二十（twentieth），'1980s' → 20 世纪 80 年代；不是就 null。 */
export function numeralSenses(word) {
  const text = String(word ?? '').toLowerCase()
  const n = Number(text.match(/^(\d{1,4})(?:st|nd|rd|th)$/u)?.[1])
  if (n > 0) {
    const read = ordinalWord(n)
    return [{ pos: 'num.', zh: read ? `第${chineseNumber(n)}（${read}）` : `第 ${n}` }]
  }
  const [, century, decade] = text.match(/^(\d{2})?(\d0)s$/u) ?? []
  if (!decade) return null
  if (century) {
    const at = Number(century) + 1
    return [{ pos: 'n.', zh: decade === '00' ? `${century}00 年代（${at} 世纪头十年）` : `${at} 世纪 ${decade} 年代` }]
  }
  if (Number(decade) < 10) return null
  return [{ pos: 'n.', zh: `${decade} 年代` }, { pos: 'n.', zh: `（年龄、气温等）${decade} 到 ${Number(decade) + 9}` }]
}
