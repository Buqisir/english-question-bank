// 一个词的另一种英美拼写（summarise ↔ summarize、fulfilment ↔ fulfillment）。查词落空时拿来再试一次（BUB-518，规划 12-24）。
// 只给候选：查得到词条才算数，所以拼不出真词的候选不要紧；要防的是撞上另一个词（prise ≠ prize、tiled ≠ tilled、scoured ≠ scored）。

// 只有一种写法的词干，写成另一种是拼错，不替它找：advertise、practise 只有 -ise，capsize、oversized 只有 -ize。
const ONLY_ISE = /(?:advert|adv|appr|^ar|chast|circumc|compr|comprom|conc|cru|^dem|desp|dev|disgu|enfranch|enterpr|exc|exerc|expert|franch|fundra|improv|inc|^ir|likew|merchand|moonr|otherw|parad|pra|pract|prec|prem|prom|rev|sunr|superv|surm|surpr|telev|tenn|tort|unw)iz/u
const ONLY_IZE = /(?:caps|downs|mids|outs|overs|res|se)is/u
// 换法两边都写：[英式, 美式]。元音打头的那段用来挡一个音节的词：pour、tile、prise 不参加。
const RULES = [
  [/^(.{3,}|.*[aeiouy].+)is(e[ds]?|ers?|ing|ations?|ational|able)$/u, '$1iz$2', ONLY_IZE],
  [/^(.{3,}|.*[aeiouy].+)iz(e[ds]?|ers?|ing|ations?|ational|able)$/u, '$1is$2', ONLY_ISE],
  [/^(.*[aeiouy].*)ys(e[ds]?|ers?|ing)$/u, '$1yz$2'],
  [/^(.*[aeiouy].*)yz(e[ds]?|ers?|ing)$/u, '$1ys$2'],
  [/^(.*[aeiou].*)our(s|ed|ing|ers?|able|ably|ful|less|ites?|hoods?|ly)?$/u, '$1or$2'],
  [/^(.*[aeiou].*)or(s|ed|ing|ers?|able|ably|ful|less|ites?|hoods?|ly)?$/u, '$1our$2'],
  [/^(.*[aeiou].*[tb])re(s|d)?$/u, '$1er$2'],
  [/^(.*[aeiou].*[tb])er(s|ed)?$/u, '$1re$2'],
  // 两个音节以上才有双写 l 的两种写法（travelled / traveled）；一个音节的双写不双写是两个词（tilled / tiled）。
  [/^(.*[aeiou].*[aeiou])ll(ed|ing|ers?|ery|ous)$/u, '$1l$2'],
  [/^(.*[aeiou].*[aeiou])l(ed|ing|ers?|ery|ous)$/u, '$1ll$2'],
  [/^(.*[aeiou].*[aeiou])l(s|ments?)?$/u, '$1ll$2'],
  [/^(.*[aeiou].*[aeiou])ll(s|ments?)?$/u, '$1l$2'],
  [/^(.*[aeiou])l(ful|fully|fulness)$/u, '$1ll$2'],
  [/^(.*[aeiou])ll(ful|fully|fulness)$/u, '$1l$2'],
  [/^(.*[aeiou].*en)ce(s|less)?$/u, '$1se$2'],
  [/^(.*[aeiou].*en)se(s|less)?$/u, '$1ce$2'],
  [/^(.*[aeiou].+)ogue(s?)$/u, '$1og$2'],
  [/^(.*[aeiou].+)og(s?)$/u, '$1ogue$2'],
]
const PAIRS = [['grey', 'gray'], ['mould', 'mold'], ['plough', 'plow'], ['sceptic', 'skeptic'], ['judgement', 'judgment'], ['programme', 'program'], ['ageing', 'aging'],
  // ae / oe 只按词干认，不见 e 就试：goes、does 会撞上别的词。
  ['aesthet', 'esthet'], ['anaem', 'anem'], ['anaesth', 'anesth'], ['archaeo', 'archeo'], ['caesar', 'cesar'], ['diarrhoea', 'diarrhea'], ['encyclopaed', 'encycloped'],
  ['faec', 'fec'], ['foetal', 'fetal'], ['foetus', 'fetus'], ['gynaeco', 'gyneco'], ['haemo', 'hemo'], ['leukaem', 'leukem'], ['manoeuvre', 'maneuver'], ['mediaeval', 'medieval'],
  ['oestrogen', 'estrogen'], ['orthopaed', 'orthoped'], ['paediatr', 'pediatr'], ['palaeo', 'paleo']]
// 换过去是另一个词：timbre 音色，timber 木材。
const OTHER_WORDS = /^timb(?:re|er)/u

export function otherSpellings(word) {
  const out = new Set()
  if (OTHER_WORDS.test(word)) return []
  for (const [pattern, swap, except] of RULES) if (pattern.test(word) && !except?.test(word)) out.add(word.replace(pattern, swap))
  for (const [uk, us] of PAIRS) {
    if (word.includes(uk)) out.add(word.replace(uk, us))
    else if (word.includes(us)) out.add(word.replace(us, uk))
  }
  out.delete(word)
  return [...out]
}
