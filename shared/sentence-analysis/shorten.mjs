// 收短：把长句从最里层的修饰开始一层层收起来，每一步都还是一句通顺的英语，最后剩下主干。
// 只用分析里已有的成分和从属关系，不改词、不加词。
import { briefText, coverage, fitsLine, settleLayout, unitText, unitTrunkText } from './derive.mjs'
import { isNonfiniteForm, senseLabel } from './enums.mjs'

const OPTIONAL_ROLES = ['parenthetical', 'attributive', 'appositive', 'adverbial']
// 最外层再按这个次序分开收：先收插在旁边的，再收挂在名词上的，最后收挂在动词上的。
const OUTER_ORDER = [['parenthetical'], ['attributive', 'appositive'], ['adverbial']]

const NEGATIVE = /^(not|never|no|nor|neither|hardly|scarcely|barely|seldom|rarely|little|few|only|without)\b/i
const BE = /(^|\s)(am|is|are|was|were|be|been|being|'s|'re|'m)$/i
// 名词自己站不住，要靠后面的定语才说得清：those who …，the one that …，the same … as …
const LEANING_NOUN = /(^|\s)(those|that|one|ones|he|she|they|anyone|everyone|someone|same|such|way|fact|number|amount|kind|sort|type|lot)$/i
const LEANING_ADJECTIVE = /(^|\s)(likely|unlikely|able|unable|ready|willing|unwilling|sure|certain|bound|supposed|eager)(\s|$)/i
// 动词离开这个介词就不成句，或者换了意思。
const VERB_NEEDS = {
  account: 'for', adapt: 'to', add: 'to', aim: 'at', amount: 'to', apply: 'to', approve: 'of', arrive: 'at in', base: 'on',
  belong: 'to', benefit: 'from', cling: 'to', compare: 'with to', compete: 'with for', concentrate: 'on', consist: 'of in',
  contribute: 'to', cope: 'with', deal: 'with', depend: 'on upon', devote: 'to', differ: 'from in', engage: 'in with', escape: 'from',
  expose: 'to', focus: 'on', insist: 'on', interact: 'with', interfere: 'with', invest: 'in', keep: 'from in', lead: 'to', lie: 'in on',
  listen: 'to', live: 'in on at with', long: 'for', look: 'at for after into like', object: 'to', participate: 'in', point: 'to at out',
  prevent: 'from', protect: 'from against', provide: 'with for', put: 'in on into to at under', range: 'from', refer: 'to', regard: 'as',
  relate: 'to', rely: 'on upon', remind: 'of', rest: 'on', result: 'in from', serve: 'as', set: 'in on', sit: 'in on at', stand: 'in on for',
  stem: 'from', stick: 'to', suffer: 'from', think: 'of about', transform: 'into', translate: 'into', treat: 'as with', turn: 'into to',
  view: 'as', wait: 'for', work: 'as', wander: 'into',
}

const word = (analysis, index) => analysis.tokens[index]?.text || ''
const isPunct = (analysis, index) => analysis.tokens[index]?.kind === 'punct'
const first = (indexes) => Math.min(...indexes)

function needsPreposition(analysis, verb, indexes) {
  const allowed = verb.split(/\s+/).flatMap((text) => {
    const low = text.toLowerCase()
    const stems = [low, low.replace(/s$/, ''), low.replace(/es$/, ''), low.replace(/ies$/, 'y'), low.replace(/ied$/, 'y'),
      low.replace(/ed$/, ''), low.replace(/d$/, ''), low.replace(/ing$/, ''), low.replace(/ing$/, 'e'),
      low.replace(/(.)\1(ing|ed)$/, '$1'), { put: 'put', led: 'lead', lay: 'lie', thought: 'think', stood: 'stand', sat: 'sit', stuck: 'stick', dealt: 'deal', kept: 'keep' }[low]]
    return stems.flatMap((stem) => (stem && Object.hasOwn(VERB_NEEDS, stem) ? VERB_NEEDS[stem].split(' ') : []))
  })
  return allowed.includes(word(analysis, first(indexes)).toLowerCase())
}

// 每个成分能不能单独收起来。拿不准就留着：少收一步，好过收出一句病句。
function collapsible(analysis) {
  const units = new Map(analysis.units.map((unit) => [unit.id, unit]))
  const cover = new Map(analysis.units.map((unit) => [unit.id, coverage(analysis, unit.id)]))
  const inLayer = (layerId) => analysis.units.filter((unit) => unit.layerId === layerId)
  const pairs = analysis.relations.filter((relation) => relation.kind === 'subject-predicate')
  // 后半句省了谓语（…, and ozone levels as much as 30%），靠状语才读得通；
  // 前半句对着说的那个也一起留下。
  const gapped = new Set(analysis.units.filter((unit) => {
    if (unit.role !== 'predicate') return false
    const own = first(cover.get(unit.id))
    return pairs.some((pair) => pair.to.includes(unit.id) && units.get(pair.from) && first(cover.get(pair.from)) > own
      && pairs.some((other) => other.from !== pair.from && other.to.includes(unit.id) && first(cover.get(other.from)) < own))
  }).map((unit) => unit.layerId))
  const targetOf = (unit) => units.get(analysis.relations.find((relation) => relation.from === unit.id && relation.kind === 'modifies')?.to[0])
    || (unit.role === 'adverbial' ? inLayer(unit.layerId).find((other) => ['predicate', 'nonfinite-verb'].includes(other.role)) : undefined)

  const keeps = (unit) => {
    const own = cover.get(unit.id)
    const text = unitText(analysis, unit)
    const layer = inLayer(unit.layerId)
    const target = targetOf(unit)
    const parent = units.get(unit.parentId)
    if (!own.size || unit.connector || unit.marks?.includes('emphasized')) return true
    if (NEGATIVE.test(text)) return true
    // 并列的几项一起收，不拆开收。
    if (parent?.form === 'coordination' && parent.role === unit.role) return true
    // 引号只收走一半的不收。
    if ([...own].filter((index) => /["“”]/.test(word(analysis, index))).length % 2) return true
    // 引导词在里面作状语（where、when、why）。
    if (layer.some((other) => other.connector && [...cover.get(other.id)].every((index) => own.has(index)) && other.parentId === unit.parentId)) return true
    // 比较、so … that、too … to、the more … the more 两半互相靠着。
    if (unit.sense === 'comparison' && unit.form === 'clause') return true
    const before = analysis.tokens.slice(0, first(own)).map((token) => token.text.toLowerCase())
    // 越……就越……、开头的疑问词：收走一半，整句就不成立了。
    if (unit.role === 'adverbial' && (/^the (more|less|\w+er)\b/i.test(text) || /^(why|how|when|where)$/i.test(text))) return true
    // 省成一小截的条件（More than that, and …）：后半句靠它才说得通。
    if (unit.role === 'adverbial' && unit.form === 'phrase' && unit.obstacles?.includes('ellipsis')) return true
    // higher … than：比较的词收走了，than 就没有着落。
    if (/\b(more|less|fewer|\w{2,}er)\b/i.test(text) && !/\bthan\b/i.test(text)
      && analysis.units.some((other) => /^than\b/i.test(unitText(analysis, other)) && first(cover.get(other.id)) > Math.max(...own))) return true
    // likely to …、able to …：不定式是形容词的后半截。
    if (unit.form === 'infinitive' && unit.role === 'adverbial'
      && layer.some((other) => other.role === 'predicative' && LEANING_ADJECTIVE.test(unitText(analysis, other)))) return true
    if (/^that\b/i.test(text) && unit.role === 'adverbial' && before.some((token) => token === 'so' || token === 'such')) return true
    if (unit.form === 'infinitive' && unit.role === 'adverbial' && before.slice(-4).some((token) => token === 'too' || token === 'enough')) return true
    if (/^than\b/i.test(text) || /^as\b/i.test(text) && before.slice(-6).some((token) => ['as', 'so', 'such', 'same'].includes(token))) return true

    if (unit.role === 'attributive') {
      if (/^of\b/i.test(text)) return true
      return Boolean(target && LEANING_NOUN.test(unitTrunkText(analysis, target).trim()) && !unit.marks?.includes('non-restrictive'))
    }
    if (unit.role !== 'adverbial') return false

    const predicate = layer.find((other) => other.role === 'predicate')
    if (gapped.has(unit.layerId) && predicate && first(own) > first(cover.get(predicate.id))) return true
    const holder = units.get(unit.layerId)
    // released by vehicles、carried out by …：收走后只剩一个动词，要收就连它一起收。
    if (holder && isNonfiniteForm(holder.form)) {
      const verb = layer.filter((other) => other.role === 'nonfinite-verb')
      const rest = [...cover.get(holder.id)].filter((index) => !own.has(index) && !isPunct(analysis, index)
        && !verb.some((other) => cover.get(other.id).has(index))
        && !layer.some((other) => other.role === 'adverbial' && cover.get(other.id).has(index)))
      if (!rest.some((index) => word(analysis, index).toLowerCase() !== 'to')) return true
    }
    // 挂在形容词、名词上的状语（able to …、afraid of …）是它的后半截。
    const verbal = !target || ['predicate', 'nonfinite-verb'].includes(target.role) || target.form === 'verb-group' || target.form === 'clause' || target.role === 'head'
    if (!verbal && first(own) > first(cover.get(target.id))) return true
    const verb = target && target.form !== 'clause' ? target : predicate
    if (verb && first(own) > first(cover.get(verb.id))) {
      const verbText = unitText(analysis, verb)
      if (needsPreposition(analysis, verbText, own)) return true
      const complete = layer.some((other) => ['object', 'predicative', 'object-complement', 'subject-complement'].includes(other.role))
      if (BE.test(verbText) && !complete) return true
    }
    // 状语提前引起的倒装，收走后语序就不对了。
    const subject = layer.find((other) => other.role === 'subject')
    if (predicate && subject && first(own) < first(cover.get(predicate.id)) && first(cover.get(predicate.id)) < first(cover.get(subject.id))) return true
    return false
  }
  return { units, cover, targetOf, list: analysis.units.filter((unit) => OPTIONAL_ROLES.includes(unit.role) && !keeps(unit)) }
}

const cache = new WeakMap()

/** 每一步收起哪些成分；空数组表示这句没有可收的。 */
export function shortenSteps(analysis) {
  if (cache.has(analysis)) return cache.get(analysis)
  const { units, cover, list } = collapsible(analysis)
  const ids = new Set(list.map((unit) => unit.id))
  const size = (group) => new Set(group.flatMap((unit) => [...cover.get(unit.id)].filter((index) => !isPunct(analysis, index)))).size
  const depth = (unit) => {
    let count = 0
    for (let parent = units.get(unit.parentId), guard = 0; parent && guard < 32; parent = units.get(parent.parentId), guard += 1) if (ids.has(parent.id)) count += 1
    return count
  }
  const layers = []
  for (const unit of list) (layers[depth(unit)] ||= []).push(unit)
  const [outer = [], ...inner] = layers
  const groups = [...inner.reverse(), ...OUTER_ORDER.map((roles) => outer.filter((unit) => roles.includes(unit.role)))].filter((group) => group?.length)
  // 只有一个词的一层太碎，并到下一步里。
  const steps = []
  let carry = []
  groups.forEach((group, index) => {
    const joined = [...carry, ...group]
    carry = []
    if (size(joined) < 2 && index < groups.length - 1) carry = joined
    else steps.push(joined)
  })
  const result = steps.map((group) => group.sort((a, b) => first(cover.get(a.id)) - first(cover.get(b.id))).map((unit) => unit.id))
  cache.set(analysis, result)
  return result
}

function hiddenTokens(analysis, step) {
  const gone = new Set(shortenSteps(analysis).slice(0, step).flat().flatMap((id) => [...coverage(analysis, id)]))
  if (!gone.size) return gone
  const count = analysis.tokens.length
  const connectors = new Set(analysis.units.filter((unit) => unit.connector).flatMap((unit) => [...coverage(analysis, unit.id)]))
  const needsComma = new Set([
    ...analysis.units.filter((unit) => unit.connector === 'coordinator').map((unit) => unit.spans[0].start),
    ...collapsible(analysis).list.filter((unit) => word(analysis, unit.spans[0].start - 1) === ',').map((unit) => unit.spans[0].start),
  ])
  const near = (from, delta) => {
    let index = from + delta
    while (index >= 0 && index < count && gone.has(index)) index += delta
    return index
  }
  // 紧跟在收走的词后面的中文注释一起走：cognitive (认知的)。
  for (let index = 1; index < count; index += 1) {
    if (word(analysis, index) !== '(' && word(analysis, index) !== '（' || gone.has(index) || !gone.has(index - 1)) continue
    let end = index
    while (end < count && !/^[)）]$/.test(word(analysis, end))) end += 1
    if (end < count) for (let at = index; at <= end; at += 1) gone.add(at)
  }
  // 收走的那段正好打头（… told [if they waited], they would …），它后面的逗号跟着它走。
  const units = new Map(analysis.units.map((unit) => [unit.id, unit]))
  const leads = new Set(shortenSteps(analysis).slice(0, step).flat().flatMap((id) => {
    const own = coverage(analysis, id)
    const layer = units.get(units.get(id).layerId)
    return layer?.role && first(own) === first(coverage(analysis, layer.id)) ? [Math.max(...own) + 1] : []
  }))
  const inRole = (index, role) => analysis.units.some((unit) => unit.role === role && coverage(analysis, unit.id).has(index))
  const same = (a, b) => word(analysis, a) === word(analysis, b) || /^[—–-]$/.test(word(analysis, a)) && /^[—–-]$/.test(word(analysis, b))
  // 收走的词两边剩下的逗号、破折号：成对的一起走，挨着句首、句末、引导词的也走。
  for (let changed = true; changed;) {
    changed = false
    for (let index = 0; index < count; index += 1) {
      if (gone.has(index) || !/^[,;:—–-]$/.test(word(analysis, index))) continue
      const left = near(index, -1)
      const right = near(index, 1)
      const cutLeft = left !== index - 1
      const cutRight = right !== index + 1
      if (!cutLeft && !cutRight) continue
      const opens = cutLeft && (left < 0 || connectors.has(left) || leads.has(index)
        || isPunct(analysis, left) && !/[)）”"%]/.test(word(analysis, left))
        // 主语收短以后直接接谓语，中间不留逗号。
        || inRole(left, 'subject') && inRole(right, 'predicate') && !inRole(right, 'subject') && !inRole(left, 'predicate'))
      const closes = cutRight && (right >= count || isPunct(analysis, right) && !/[(（“"]/.test(word(analysis, right)))
      // 一对逗号夹着的插进来的话整段走了，两个都去掉；后面还接着另一段修饰或并列时留一个。
      const pair = cutRight && same(index, right)
      // 引号里收尾的那个逗号留着：“… a part,” Curtin says.
      if (pair && !needsComma.has(near(right, 1)) && !/^[”"]$/.test(word(analysis, right + 1))) gone.add(right)
      if (opens || closes || pair || cutLeft && cutRight) { gone.add(index); changed = true }
    }
  }
  // 句末的句号跟着最后一段一起收走了，补回来。
  let last = count - 1
  while (last > 0 && isPunct(analysis, last) && !/^[.?!]$/.test(word(analysis, last))) last -= 1
  if (/^[.?!]$/.test(word(analysis, last))) gone.delete(last)
  return gone
}

/** 收到第几步时屏幕上的词，和还原用同一种排法，所以动法也一样。 */
export function shortenLayout(analysis, step) {
  const gone = hiddenTokens(analysis, step)
  return settleLayout(analysis, analysis.tokens.flatMap((_, index) => (gone.has(index) ? [] : [{ kind: 'token', index, lowercase: false }])))
}

export function shortenText(analysis, step) {
  return shortenLayout(analysis, step).map((item) => {
    const text = word(analysis, item.index)
    return `${item.gap}${item.capitalize ? text[0].toUpperCase() + text.slice(1) : text}`
  }).join('')
}

/** 只留下还看得见的词和成分，标签、划线、难点都照它画；下标不变。 */
export function shortenedAnalysis(analysis, step) {
  const gone = hiddenTokens(analysis, step)
  if (!gone.size) return analysis
  const units = analysis.units.flatMap((unit) => {
    const spans = []
    for (const index of [...coverage(analysis, unit.id)].filter((at) => !gone.has(at)).sort((a, b) => a - b)) {
      const last = spans.at(-1)
      if (last && last.end === index) last.end += 1
      else spans.push({ start: index, end: index + 1 })
    }
    return spans.some((span) => !isPunct(analysis, span.start)) ? [{ ...unit, spans }] : []
  })
  const alive = new Set(units.map((unit) => unit.id))
  return {
    ...analysis,
    units,
    relations: analysis.relations.flatMap((relation) => {
      const to = relation.to.filter((id) => alive.has(id))
      return alive.has(relation.from) && to.length ? [{ ...relation, to }] : []
    }),
    restores: analysis.restores.filter((restore) => alive.has(restore.unitId) && alive.has(restore.scopeId)),
  }
}

const NOUNS = { parenthetical: '插入语', attributive: '定语', appositive: '同位语', adverbial: '状语' }
const COUNTS = ['', '一', '两', '三', '四', '五', '六']

/** 这一步收起了什么；收完最后一步时说明剩下的是主干。 */
export function shortenNote(analysis, step) {
  const steps = shortenSteps(analysis)
  const { units, targetOf } = collapsible(analysis)
  const ids = new Set(steps[step - 1])
  const inside = (unit) => {
    for (let parent = units.get(unit.parentId), guard = 0; parent && guard < 32; parent = units.get(parent.parentId), guard += 1) if (ids.has(parent.id)) return true
    return false
  }
  // 跟着外层一起走的里层不单独提。
  const gone = [...ids].map((id) => units.get(id)).filter((unit) => !inside(unit))
  const parts = OPTIONAL_ROLES.flatMap((role) => {
    const group = gone.filter((unit) => unit.role === role)
    if (!group.length) return []
    const targets = role === 'parenthetical' ? [] : [...new Set(group.map((unit) => targetOf(unit)).filter(Boolean).map((unit) => briefText(unitTrunkText(analysis, unit))))]
    const noun = group.length === 1 && group[0].role === 'adverbial' ? `${senseLabel(group[0].sense) || ''}状语` : NOUNS[role]
    return [{ named: targets.length ? `${targets.join('、')} 的${group.length > targets.length ? `${COUNTS[group.length] || group.length}处` : ''}${noun}` : noun,
      counted: `${COUNTS[group.length] || group.length}处${noun}` }]
  })
  const tail = step >= steps.length ? '；剩下主干' : ''
  const say = (key) => {
    const text = parts.map((part) => part[key]).join('、')
    return `收起了${/^[A-Za-z“"]/.test(text) ? ' ' : ''}${text}${tail}`
  }
  return fitsLine(say('named')) ? say('named') : say('counted')
}
