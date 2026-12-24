// 语法单空题的细类（24 考点、115 路线下面再分一层；规则见「语法填空切题与配相似方案」第二节，2026-12-23，BUB-663）。
// 由考点、路线、特征、提示词、答案算出稳定的键和中文叫法。算不出就返回 null，不猜，由标签自查列出来。
// 靠预制质检模型标注的只有（见 qc）：介词跟谁搭配 partner、表顺承的 and 连的是什么 joins，没标之前 pending 写明缺哪一样；
// 以及标签和程序都定不了前后置的分词定语 position。
// 键只增不改名：配题、错题统计会按它归类。
import { grammarRouteLabel } from './labels.mjs'

export const PREPOSITION_PARTNERS = Object.freeze({
  verb: '跟动词搭配', adjective: '跟形容词搭配', noun: '跟名词搭配', phrase: '固定短语', pair: '成对结构', meaning: '按意思选',
})
export const AND_JOINS = Object.freeze({ words: '连接词或短语', predicates: '连接并列谓语', clauses: '连接两个句子' })

const TENSES = {
  present: '一般现在时', past: '一般过去时', future: '将来时', 'present-progressive': '现在进行时', 'past-progressive': '过去进行时',
  'present-perfect': '现在完成时', 'past-perfect': '过去完成时', 'present-perfect-progressive': '现在完成进行时',
  'past-perfect-progressive': '过去完成进行时', modal: '情态动词加动词',
}
const FORMS = { 'to-do': 'to do', 'to-be-done': 'to be done', 'to-have-done': 'to have done', doing: 'doing', 'being-done': 'being done', 'having-done': 'having done', done: 'done' }

const words = text => String(text ?? '').trim().toLowerCase().replace(/[‘’ʼ′`´]/g, "'").split(/\s+/).filter(Boolean)
const has = (list, ...any) => any.some(word => list.includes(word))

// 由名词变来、又看不出后缀的动词原形；以 -eed 结尾的也不是过去式。
export const BARE_VERBS = new Set(['succeed', 'proceed', 'exceed', 'feed', 'bleed', 'breed', 'speed', 'need', 'heed', 'seed', 'weed', 'sell', 'believe', 'choose', 'live', 'prove', 'lose', 'breathe', 'think', 'speak', 'sing', 'fly', 'grow', 'give'])

// -ing 结尾但不是动词的常见词；building、swimming 两可的不列，误放一条比导题卡住好。
const NOT_DOING = '(?:\\w*thing|during|king|spring|string|ring|wing|morning|evening|ceiling|sibling|darling|interesting|amazing|exciting|boring|surprising|confusing|tiring|willing|charming|outstanding|challenging)'
const BE_THEN_DOING = new RegExp(`^\\s*(?:[（(][^)）]*[)）]\\s*)?(?:(?:not|now|no longer|still|also|just|always|already|often|even|then|both|all|currently|constantly|[a-z]+ly)\\s+){0,2}(?!${NOT_DOING}\\b)[a-z]+ing\\b`, 'i')

/**
 * 答案只有一个 be、doing 印在空后面（are ____ now questioning）：可以是进行时，返回该时态；不是就返回 null。
 * 只能用来放行进行时路线，不能据此断定：among them were pitching pots 里的 doing 是名词。
 * @param {string} answer @param {string|null|undefined} after 空后的文字，可以带着「(be)」提示词
 */
export function progressiveAcrossBlank(answer, after) {
  if (!BE_THEN_DOING.test(after ?? '')) return null
  const form = words(answer).join(' ')
  return ['am', 'is', 'are'].includes(form) ? 'present-progressive' : ['was', 'were'].includes(form) ? 'past-progressive' : null
}

/** 谓语答案的时态。只剩动词原形时（value、put）答案自己看不出，按路线分。 */
export function finiteTense(answer, hint, route) {
  const parts = words(answer)
  const last = parts.at(-1) ?? ''
  const progressive = parts.length > 1 && last.endsWith('ing') || parts.includes('being')
  if (has(parts, 'will', 'shall')) return 'future'
  // 「can ____ (use) → be used」：情态动词在题面里，空里只剩 be done。
  if (parts.length > 1 && parts[0] === 'be') return 'modal'
  if (has(parts, 'can', 'could', 'may', 'might', 'must', 'should', 'would')) return 'modal'
  if (has(parts, 'have', 'has') && parts.length > 1) return progressive ? 'present-perfect-progressive' : 'present-perfect'
  if (parts.includes('had') && parts.length > 1) return progressive ? 'past-perfect-progressive' : 'past-perfect'
  if (has(parts, 'am', 'is', 'are')) return progressive ? 'present-progressive' : 'present'
  if (has(parts, 'was', 'were')) return progressive ? 'past-progressive' : 'past'
  const base = words(hint).join(' ')
  if (has(parts, 'do', 'does') && parts.length > 1) return 'present'
  if (parts.includes('did') && parts.length > 1) return 'past'
  if (parts.length !== 1 || last.endsWith('ing') && !base.endsWith('ing')) return null
  // strengthen、realize、enrich 这类由名词、形容词变来的动词原形，和提示词不同也不是过去式。
  const bare = last === base || BARE_VERBS.has(last) || /(?:i[sz]e|ify|en)$/.test(last) && !/(?:i[sz]e|ify|en)$/.test(base) || /^e[nm]/.test(last) && base && last.slice(2) === base
  if (bare) return /^present-(?:stable|frequency)/.test(route ?? '') ? 'present' : /^past-(?:explicit|context|narrative)/.test(route ?? '') ? 'past' : null
  if (last === 'has') return 'present'
  // 第三人称单数不和提示词比词形：courage → encourages、food → feeds、sale → sells。
  return /[^s]s$/.test(last) ? 'present' : 'past'
}

// 后缀表。顺序就是判断顺序（长的、专门的在前）；每条 [键, 叫法, 正则]。正则只看答案的结尾。
const NOUN_SUFFIXES = [
  ['tion', '-tion / -sion', /(?:t|s)ion$/],
  ['ment', '-ment', /ment$/],
  ['ness', '-ness', /ness$/],
  ['cy', '-cy', /cy$/],
  ['ity', '-ity / -ty', /ty$/],
  ['ance', '-ance / -ence', /(?:a|e)nce$/],
  ['ship', '-ship / -hood / -dom', /(?:ship|hood|dom)$/],
  ['ism', '-ism / -asm', /(?:is|as)m$/],
  ['person', '表示人（-er、-or、-ist、-ian、-ant）', /(?:er|or|ist|ian|ant|ee)$/],
  ['ure', '-ure', /ure$/],
  ['al', '-al', /al$/],
  ['age', '-age', /age$/],
  ['ing', '-ing', /ing$/],
  ['th', '-th / -t', /(?:th|ght)$/],
  ['ive', '-ive', /ive$/],
  ['ful', '-ful', /ful$/],
  ['y', '-y / -ry', /y$/],
]
const ADJECTIVE_SUFFIXES = [
  ['ful', '-ful', /ful$/],
  ['less', '-less', /less$/],
  ['able', '-able / -ible', /(?:a|i)ble$/],
  ['ous', '-ous / -ious', /ous$/],
  ['ive', '-ive', /ive$/],
  ['ical', '-ical', /ical$/],
  ['al', '-al / -ial', /al$/],
  ['ic', '-ic', /ic$/],
  ['ary', '-ary / -ory', /(?:a|o)ry$/],
  ['ent', '-ent / -ant', /(?:e|a)nt$/],
  ['ate', '-ate', /ate$/],
  ['some', '-some', /some$/],
  ['ern', '-ern', /ern$/],
  ['ing', '-ing', /ing$/],
  ['ed', '-ed', /ed$/],
  ['en', '-en', /en$/],
  ['ly', '-ly', /ly$/],
  ['y', '-y', /y$/],
]
const VERB_SUFFIXES = [['en', '-en', /en(?:s|ed|ing)?$/], ['ize', '-ize / -ise', /i[sz](?:e|es|ed|ing)$/], ['ify', '-ify', /if(?:y|ies|ied|ying)$/]]
// 看着像某个后缀、其实不是的，和没有后缀的变化：逐个列，不靠规则。
const IRREGULAR = new Set(['applaud>applause', 'believe>belief', 'choose>choice', 'complain>complaint', 'emphasize>emphasis', 'emphasise>emphasis', 'fly>flight',
  'food>feed', 'full>fill', 'hot>heat', 'lose>loss', 'poor>poverty', 'proud>pride', 'prove>proof', 'pursue>pursuit', 'sell>sale', 'sleep>asleep', 'think>thought',
  'blood>bleed', 'die>death', 'die>dead', 'europe>european', 'live>alive', 'live>life', 'respond>response', 'succeed>success', 'expend>expense', 'practise>practice',
  'advise>advice', 'speak>speech', 'behave>behaviour', 'behave>behavior', 'diversity>diverse', 'know>knowledge', 'analyze>analysis', 'analyse>analysis'])
const NEGATIVE = /^(?:un|in|im|il|ir|dis|non-?)(?=\p{L}{3})/u

const singular = word => (/(?:ss|us|is)$/.test(word) ? word : word.replace(/ies$/, 'y').replace(/s$/, ''))

/** 派生题的后缀类：{ key, label }，查不出是 null。 */
export function suffixCategory(hint, answer, target) {
  const base = words(hint).join(' ')
  let word = words(answer).at(-1) ?? ''
  if (!base || !word) return null
  if (target === 'noun') word = singular(word)
  if (word === singular(base) || word === base) return null // 只差单复数或没变，不是派生
  if (IRREGULAR.has(`${base}>${word}`)) return { key: 'irregular', label: '不规则变化' }
  const prefix = NEGATIVE.exec(word)?.[0]
  const negative = Boolean(prefix) && word.slice(prefix.length).startsWith(base.slice(0, 3))
  if (negative && word.slice(prefix.length) === base) return { key: 'neg', label: '加否定前缀' }
  const table = { noun: NOUN_SUFFIXES, adjective: ADJECTIVE_SUFFIXES, verb: VERB_SUFFIXES }[target]
  // 提示词自己就以这个后缀结尾的不算（excellent → excellence 看 -ence，不看 -ent）；整个词加上去的除外。
  const found = table.find(([, , pattern]) => pattern.test(word) && (!pattern.test(base) || word.startsWith(base)))
  if (!found) return null
  return negative ? { key: `neg-${found[0]}`, label: `加否定前缀，再加 ${found[1]}` } : { key: found[0], label: found[1] }
}

const NOT_A_NOUN = /^(?:[.,;:!?)\]”"—–-]|(?:by|in|on|at|to|for|from|with|of|as|into|through|over|under|between|among|about|after|before|during|within|without|across|along|around|against|throughout|toward|towards|onto|near|upon|the|a|an|this|these|those|his|her|its|their|our|my|your|and|or|that|when|where|how|up|out|down|off|away|back|together|only|directly|specifically|is|are|was|were|has|have|had|will|can|could|may)\b|\d|$)/i
const OPENS_A_NOUN = /(?:^|[^\p{L}])(?:the|a|an|this|these|those|his|her|its|their|our|my|your|some|many|several|more|most|other|and|of|in|with|by|for|from|into)\s*$/iu

/** 分词作定语在名词前还是后：标签有就用标签；没有就看空后面是不是紧跟名词，两边说法不一致时不定。 */
export function participlePosition(features, stem) {
  if (features?.includes('preposed')) return 'pre'
  if (features?.includes('postposed')) return 'post'
  if (!stem) return null
  const after = stem.after.trimStart()
  const opens = OPENS_A_NOUN.test(stem.before)
  if (NOT_A_NOUN.test(after)) return opens ? null : 'post'
  return opens ? 'pre' : null
}

/** 定语从句是不是限制性：标签有就用标签；没有就看关系词（或它前面的介词）前面有没有逗号。 */
export function relativeRestriction(features, route, stem) {
  if (features?.includes('non-restrictive')) return 'non-restrictive'
  if (features?.includes('restrictive')) return 'restrictive'
  if (!stem) return null
  const lead = route === 'preposition-relative' ? stem.before.replace(/(?:\s*[\p{L}]+){1,3}\s*$/u, '') : stem.before
  return /[,，—–]\s*$/.test(lead) ? 'non-restrictive' : 'restrictive'
}

/**
 * @param {{facetKey: string|null, route: string|null, features?: string[], hint?: string|null, answers?: string[], answer?: string,
 *   voice?: string|null, form?: string|null, stem?: {before: string, after: string}, qc?: {partner?: string|null, joins?: string|null, position?: string|null}|null}} item
 * @returns {{key: string, label: string, pending?: 'partner'|'joins'} | null}
 */
export function fineGrammarCategory({ facetKey, route, features = [], hint = null, answers = [], answer = answers[0], voice = null, form = null, stem = null, qc = null }) {
  if (!facetKey || !route || !answer) return null
  const short = facetKey.replace(/^grammar-fill\./, '')
  const routeLabel = grammarRouteLabel(facetKey, route)
  const make = (parts, label, pending) => ({ key: [short, ...parts].join('/'), label, ...(pending ? { pending } : {}) })
  const word = words(answer).join(' ')
  const finite = () => {
    const tense = /^(?:present|past)-progressive-/.test(route) && progressiveAcrossBlank(answer, stem?.after) || finiteTense(answer, hint, route)
    return tense && voice ? { key: [tense, voice], label: `${TENSES[tense]}，${voice === 'passive' ? '被动' : '主动'}` } : null
  }

  if (short === 'given.verb.finite') {
    const axes = finite()
    return axes && make([route, ...axes.key], `${routeLabel}（${axes.label}）`)
  }
  if (short === 'given.verb.non-finite') {
    if (!FORMS[form]) return null
    if (route !== 'attributive-participle') return make([route, form], `${routeLabel}（${FORMS[form]}）`)
    const position = participlePosition(features, stem) ?? (['pre', 'post'].includes(qc?.position) ? qc.position : null)
    return position && make([route, position, form], `分词作${position === 'pre' ? '前置' : '后置'}定语，用 ${FORMS[form]}`)
  }
  if (short === 'given.conversion.noun-to-verb') {
    const suffix = suffixCategory(hint, answer, 'verb')
    const axes = route === 'finite-result' ? finite() : FORMS[form] ? { key: [form], label: FORMS[form] } : null
    return axes && make([route, suffix?.key ?? 'same', ...axes.key], `${routeLabel}（${suffix ? suffix.label : '词形不变'}，${axes.label}）`)
  }
  const conversion = /^given\.conversion\..+-to-(noun|adjective)$/.exec(short)
  if (conversion) {
    const suffix = suffixCategory(hint, answer, conversion[1])
    return suffix && make([suffix.key], `${conversion[1] === 'noun' ? '变名词' : '变形容词'}，${suffix.label}`)
  }
  if (short === 'no-hint.preposition') {
    const partner = PREPOSITION_PARTNERS[qc?.partner] ? qc.partner : null
    return partner ? make([word, partner], `介词 ${word}，${PREPOSITION_PARTNERS[partner]}`) : make([word], `介词 ${word}`, 'partner')
  }
  if (short === 'no-hint.conjunction.coordinating') {
    if (route !== 'addition-sequence' || word !== 'and') return make([route, word], `${routeLabel}，${word}`)
    const joins = AND_JOINS[qc?.joins] ? qc.joins : null
    return joins ? make([route, word, joins], `and ${AND_JOINS[joins]}`) : make([route, word], '表顺承的 and', 'joins')
  }
  if (short === 'no-hint.conjunction.relative-clause') {
    const restrictive = relativeRestriction(features, route, stem)
    if (!restrictive) return null
    // 限制性从句里 that / which 通常都行，算同一类；答案并列 who/that 的归 who。
    const all = [word, ...answers.map(form => words(form).join(' '))]
    const relative = all.includes('who') ? 'who' : restrictive === 'restrictive' && ['that', 'which'].includes(word) && route !== 'preposition-relative' ? 'that-which' : word
    return make([route, relative, restrictive], `${routeLabel}，${relative === 'that-which' ? 'that / which' : relative}，${restrictive === 'restrictive' ? '限制性' : '非限制性'}`)
  }
  if (['no-hint.conjunction.noun-clause', 'no-hint.conjunction.adverbial-clause'].includes(short)) return make([route, word], `${routeLabel}，用 ${word}`)
  return make([route], routeLabel)
}

/** 细类还缺哪一样要质检模型标：'partner' | 'joins' | 'position'，不缺就是 null。 */
export function missingFineLabel(item) {
  const fine = fineGrammarCategory(item)
  if (fine) return fine.pending ?? null
  return item.route === 'attributive-participle' && FORMS[item.form] ? 'position' : null
}
