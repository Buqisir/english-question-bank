import { LIMITS, lineWidth } from './constants.mjs'
import {
  PRIMARY_ROLES,
  RESTORE_BUTTON_LABELS,
  RESTORE_KIND_LABELS,
  adverbialRoleLabel,
  clauseTitleLabel,
  connectorLabel,
  formLabel,
  isLayerForm,
  isLexicalObstacle,
  isNonfiniteForm,
  markLabel,
  obstacleLabel,
  roleLabel,
  senseLabel,
  unitChipLabel,
  unitTitleLabel,
} from './enums.mjs'
import { restoreDisplay } from './restore.mjs'

const CN_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']

function indexUnits(analysis) {
  return new Map(analysis.units.map((unit) => [unit.id, unit]))
}

function firstToken(unit) {
  return unit.spans[0]?.start ?? 0
}

function byFirstToken(left, right) {
  return firstToken(left) - firstToken(right) || left.id.localeCompare(right.id)
}

export function coverage(analysis, unitId) {
  const unit = indexUnits(analysis).get(unitId)
  const covered = new Set()
  if (!unit) return covered
  for (const span of unit.spans) {
    for (let index = span.start; index < span.end; index += 1) covered.add(index)
  }
  return covered
}

function parentDepth(analysis, unitId) {
  const units = indexUnits(analysis)
  let depth = 0
  const seen = new Set([unitId])
  let current = units.get(unitId)
  while (current?.parentId) {
    if (seen.has(current.parentId)) break
    seen.add(current.parentId)
    depth += 1
    current = units.get(current.parentId)
  }
  return depth
}

export function tokenOwners(analysis) {
  const map = new Map()
  const ranked = analysis.units
    .map((unit) => ({
      id: unit.id,
      size: coverage(analysis, unit.id).size,
      depth: parentDepth(analysis, unit.id),
      tokens: coverage(analysis, unit.id),
    }))
    .sort((left, right) => left.size - right.size || right.depth - left.depth || left.id.localeCompare(right.id))
  for (const unit of ranked) {
    for (const token of unit.tokens) {
      const owners = map.get(token) || []
      owners.push(unit.id)
      map.set(token, owners)
    }
  }
  return map
}

export function hitTest(analysis, tokenIndex) {
  const owners = tokenOwners(analysis).get(tokenIndex) || []
  return owners.find((id) => !analysis.rootClauseIds.includes(id)) || null
}

export function textOfTokenIndexes(analysis, indexes) {
  const sorted = [...indexes].sort((left, right) => left - right)
  let text = ''
  sorted.forEach((tokenIndex, position) => {
    const token = analysis.tokens[tokenIndex]
    if (position > 0) {
      const previous = analysis.tokens[sorted[position - 1]]
      text += tokenIndex === sorted[position - 1] + 1
        ? analysis.source.sentenceText.slice(previous.end, token.start)
        : ' '
    }
    text += token.text
  })
  return text
}

export function unitText(analysis, unitOrId) {
  const unit = typeof unitOrId === 'string' ? indexUnits(analysis).get(unitOrId) : unitOrId
  if (!unit) return ''
  return textOfTokenIndexes(analysis, coverage(analysis, unit.id))
}

function isDescendant(analysis, unit, ancestorId) {
  const units = indexUnits(analysis)
  const seen = new Set()
  let current = unit
  while (current?.parentId) {
    if (seen.has(current.id)) return false
    seen.add(current.id)
    if (current.parentId === ancestorId) return true
    current = units.get(current.parentId)
  }
  return false
}

function layersInside(analysis, unit) {
  const inside = new Set()
  for (const other of analysis.units) {
    if (other.id === unit.id || !isLayerForm(other.form) || !isDescendant(analysis, other, unit.id)) continue
    for (const token of coverage(analysis, other.id)) inside.add(token)
  }
  return inside
}

// "some tips on [making …]": the preposition goes with the clause after it, not with tips.
// The for of "waiting for" stays with its verb, and as well as / all along close a phrase of their own.
export function leadsIntoLayer(analysis, unit, token) {
  return !['predicate', 'nonfinite-verb'].includes(unit.role)
    && PREPOSITION.test(analysis.tokens[token].text) && !/^(as|along)$/i.test(analysis.tokens[token].text)
    && layersInside(analysis, unit).has(token + 1)
    && !analysis.units.some((other) => ['predicate', 'nonfinite-verb'].includes(other.role) && coverage(analysis, other.id).has(token))
}

export function trunkTokenIndexes(analysis, unit) {
  const inside = layersInside(analysis, unit)
  const kept = [...coverage(analysis, unit.id)].filter((token) => !inside.has(token))
  const whole = kept.filter((token) => !leadsIntoLayer(analysis, unit, token))
  return whole.length > 0 ? whole : kept
}

export function unitTrunkText(analysis, unitOrId) {
  const unit = typeof unitOrId === 'string' ? indexUnits(analysis).get(unitOrId) : unitOrId
  if (!unit) return ''
  return textOfTokenIndexes(analysis, trunkTokenIndexes(analysis, unit))
}

// A trunk unit hangs off the root clause, directly or through coordination.
// A preposition's object shares the root layer (phrases open no layer) but
// sits under its adverbial, so it is not part of the trunk.
export function primaryUnits(analysis) {
  const roots = new Set(analysis.rootClauseIds)
  const units = indexUnits(analysis)
  const onTrunk = (unit) => {
    let parent = units.get(unit.parentId)
    while (parent?.form === 'coordination') parent = units.get(parent.parentId)
    return Boolean(parent && roots.has(parent.id))
  }
  return analysis.units
    .filter((unit) => unit.layerId && roots.has(unit.layerId) && PRIMARY_ROLES.includes(unit.role) && unit.form !== 'coordination' && onTrunk(unit))
    .sort(byFirstToken)
}

function sameLayer(analysis, unit, role) {
  return analysis.units.filter((other) => other.id !== unit.id && other.layerId === unit.layerId && other.role === role)
}

const LEADING_WORD = /^(who|whom|whose|which|what|when|where|why|how|whoever|whomever|whichever|whatever|whenever|wherever|however)$/i

// The words of a connector that carry a △, one per span. "of which" and "many
// of whom" are led by which and whom, so the mark sits there and the words
// before it only light up with it; "no matter what" is one fixed phrase.
export function connectorAnchors(analysis, connector) {
  return connector.spans.map((span) => {
    if (!/^(relative|conjunctive)-/.test(connector.connector)) return span.start
    for (let index = span.start; index < span.end; index += 1) {
      if (/^matter$/i.test(analysis.tokens[index].text)) return span.start
      if (LEADING_WORD.test(analysis.tokens[index].text)) return index
    }
    return span.start
  })
}

// A connector's containing clause is not necessarily the structure it connects.
export function connectorTarget(analysis, connector) {
  const units = indexUnits(analysis)
  let parent = units.get(connector.parentId)
  // "whose motions are guided": whose sits inside the subject, yet it leads the clause that subject opens.
  while (/^(relative|conjunctive)-/.test(connector.connector) && parent && !isLayerForm(parent.form) && parent.form !== 'coordination'
    && parent.parentId && (firstToken(parent) === firstToken(connector)
      // "the destination of which": of which closes the subject that opens its clause.
      || /\b(which|whom)$/i.test(unitText(analysis, connector)) && firstToken(parent) === firstToken(units.get(parent.parentId)))) parent = units.get(parent.parentId)
  if (!parent) return connector
  const indexes = coverage(analysis, parent.id)
  if (![...coverage(analysis, connector.id)].every(index => indexes.has(index))) return connector
  if (connector.connector === 'coordinator') return parent.form === 'coordination' ? parent : connector
  if (parent.form !== 'clause' || analysis.rootClauseIds.includes(parent.id)
    || parent.marks?.includes('explanatory')) return connector
  const roles = {
    'relative-pronoun': ['attributive'], 'relative-adverb': ['attributive'],
    'conjunctive-pronoun': ['subject', 'object', 'predicative', 'appositive'],
    'conjunctive-adverb': ['subject', 'object', 'predicative', 'appositive'],
    subordinator: ['subject', 'object', 'predicative', 'appositive', 'adverbial'],
  }
  return roles[connector.connector]?.includes(parent.role) ? parent : connector
}

function isComparisonConnector(analysis, unit) {
  if (!/^(as|than)$/i.test(unitText(analysis, unit).trim()) || unit.connector !== 'subordinator') return false
  // "more … than the sight of adults … as they try": this as opens a time clause of its own.
  const own = indexUnits(analysis).get(unit.parentId)
  if (own?.form === 'clause' && own.sense && own.sense !== 'comparison') return false
  const indexes = [...coverage(analysis, unit.id)]
  return analysis.units.some(candidate => {
    const comparison = candidate.sense === 'comparison' || candidate.obstacles?.some(flag =>
      ['comparison', 'as-comparison', 'comparative', 'multiple-comparison', 'double-comparative'].includes(flag))
    return comparison && indexes.every(index => coverage(analysis, candidate.id).has(index))
  })
}

// Recover only explicit paired constructions within the recorded containing
// unit. These ranges are reading feedback, never invented grammatical units.
// "…, but it is too early": the but stands between two main clauses and joins those.
function mainClauseParts(analysis, connector) {
  const at = firstToken(connector)
  const roots = analysis.rootClauseIds.map((id) => [...coverage(analysis, id)].sort((a, b) => a - b)).filter((list) => list.length > 0)
  const before = roots.filter((list) => list.at(-1) < at).at(-1)
  const after = roots.find((list) => list[0] > at)
  if (!before || !after) return []
  const words = (list) => list.slice(list.findIndex((index) => analysis.tokens[index].kind !== 'punct'), list.findLastIndex((index) => analysis.tokens[index].kind !== 'punct') + 1)
  return [words(before), words(after)]
}

export function connectorParts(analysis, connector) {
  if (!connector?.connector || connectorTarget(analysis, connector).id !== connector.id) return []
  if (connector.connector === 'coordinator' && !connector.parentId) return mainClauseParts(analysis, connector)
  const parent = indexUnits(analysis).get(connector.parentId)
  if (!parent || parent.spans.length !== 1 || connector.spans.length !== 1) return []
  const { start, end } = parent.spans[0]
  const at = connector.spans[0].start
  const tokens = analysis.tokens
  const word = index => tokens[index]?.text.toLowerCase()
  const boundary = index => /^[,;:.!?—]$/.test(tokens[index]?.text || '')
  const range = (from, to) => {
    while (from < to && tokens[from].kind === 'punct') from++
    while (to > from && tokens[to - 1].kind === 'punct') to--
    return Array.from({ length: to - from }, (_, index) => from + index)
  }
  let rightEnd = at + 1
  while (rightEnd < end && !boundary(rightEnd)) rightEnd++
  if (connector.connector === 'coordinator' && word(at) === 'but') {
    let left = at - 1
    // A comma immediately before 'but' belongs to the paired construction.
    if (word(left) === ',') left--
    while (left >= start && !boundary(left) && word(left) !== 'not') left--
    // 'not only ... but also' is additive, not corrective; a plain 'but'
    // falls through to the ordinary peer and clause rules below.
    if (word(left) === 'not' && word(left + 1) !== 'only' && word(at + 1) !== 'also') {
      const parts = [range(left + 1, at), range(at + 1, rightEnd)]
      if (parts.every(part => part.length)) return parts
    }
  }
  if (connector.connector === 'coordinator') {
    // Predicates on both sides mean whole clauses or predicates are joined;
    // matching the first peer alone would link just their subjects.
    const clauses = clauseParts(analysis, connector, parent, at)
    if (clauses) return clauses.map(([from, to]) => range(from, to))
    // Only link recorded peer constituents; never guess phrase boundaries from words.
    const peers = analysis.units.filter(unit => unit.id !== connector.id && !unit.connector
      && unit.layerId === connector.layerId && unit.role && unit.role !== 'head' && unit.form !== 'coordination'
      // An and inside "a bill or advertisement" never joins the words around that phrase.
      && unit.parentId === connector.parentId)
    const before = peers.filter(unit => unit.spans.every(span => span.end <= at))
      .sort((a, b) => Math.max(...b.spans.map(span => span.end)) - Math.max(...a.spans.map(span => span.end)))
    const after = peers.filter(unit => unit.spans.every(span => span.start > at))
      .sort(byFirstToken)
    // "open her eyes underwater and still sit": the verbs are joined, not underwater and still.
    const verbs = [before, after].map((list) => list.find((unit) => unit.role === 'nonfinite-verb'))
    const right = after[0]?.role === 'adverbial' && verbs.every(Boolean) ? verbs[1] : after[0]
    // both/either/neither open the pair, so both peers follow them.
    const left = right && (/^(both|either|neither)$/.test(word(at))
      ? after.find(unit => unit !== right && unit.role === right.role && unit.parentId === right.parentId)
      : before.find(unit => unit.role === right.role && unit.parentId === right.parentId))
    if (left && right) {
      const [a, b] = [left, right].sort(byFirstToken)
      const from = Math.max(...a.spans.map(span => span.end))
      const to = Math.min(...b.spans.map(span => span.start))
      // Between the two peers only the pair's own and/or/nor may appear.
      const paired = a !== left
      const clear = tokens.slice(from, to).every((token, offset) => from + offset === at
        // "difficult — and often dangerous": a dash right before the and only slows the reader down.
        || (!/^[;:.!?—]$/.test(token.text) || /^—+$/.test(token.text) && tokens.slice(from + offset, at).every((item) => /^—+$/.test(item.text))) && (paired || !/^(and|or|but|yet|nor)$/i.test(token.text)))
      // "instructors from X and potters from Y": a modifier pairs up only when the
      // connector touches both; otherwise the words between them are what it joins.
      const touches = paired || !['attributive', 'adverbial'].includes(right.role)
        || tokens.slice(from, to).every((token, offset) => from + offset === at || token.kind === 'punct')
      if (clear && touches) return [[...coverage(analysis, a.id)], [...coverage(analysis, b.id)]]
    }
  }
  if (word(at) === 'as' && isComparisonConnector(analysis, connector)) {
    let first = at
    let second = at + 1
    while (second < rightEnd && word(second) !== 'as') second++
    if (second >= rightEnd) {
      second = at
      first = at - 1
      while (first >= start && !boundary(first) && word(first) !== 'as') first--
      if (first < start || word(first) !== 'as') return []
    }
    const parts = [range(first + 1, second), range(second + 1, rightEnd)]
    return parts.every(part => part.length) ? parts : []
  }
  return []
}

// A coordinator between two recorded predicates of one clause, when the model
// flattened both sides into that clause instead of wrapping them in a
// coordination. With a subject on each side it joins two clauses; with the
// right side subjectless it joins two predicates that share the subject.
// Boundaries come from those recorded units and the neighbouring
// coordinators, never from the words themselves.
function clauseParts(analysis, connector, parent, at) {
  if (parent.form !== 'clause') return null
  const first = (unit) => Math.min(...unit.spans.map(span => span.start))
  const last = (unit) => Math.max(...unit.spans.map(span => span.end))
  const children = analysis.units.filter(unit => unit.parentId === parent.id)
  const coordinators = children.filter(unit => unit.connector === 'coordinator' && unit.id !== connector.id && unit.spans.length === 1)
  const floor = Math.max(first(parent), ...coordinators.filter(unit => last(unit) <= at).map(last))
  const ceiling = Math.min(last(parent), ...coordinators.filter(unit => first(unit) > at).map(first))
  const members = children.filter(unit => !unit.connector && unit.role && first(unit) >= floor && last(unit) <= ceiling)
  const side = (role, onLeft) => members.filter(unit => unit.role === role && (onLeft ? last(unit) <= at : first(unit) > at))
  const leftPredicates = side('predicate', true)
  // The right side may be recorded as one nested clause rather than flat.
  const rightClause = members.filter(unit => unit.form === 'clause' && first(unit) > at).sort(byFirstToken)[0]
  const rightPredicate = side('predicate', false).sort(byFirstToken)[0]
  const opening = rightClause && (!rightPredicate || first(rightClause) < first(rightPredicate)) ? rightClause : null
  if (!leftPredicates.length || !(rightPredicate || opening)) return null
  const rightSubject = Boolean(opening) || side('subject', false).some(unit => first(unit) < first(rightPredicate))
  const leftSubject = side('subject', true).length > 0
  if (rightSubject && !leftSubject) return null
  const leftStart = rightSubject
    ? Math.min(...members.filter(unit => last(unit) <= at).map(first))
    : Math.max(...leftPredicates.map(first))
  return [[leftStart, at], [at + 1, ceiling]]
}

// "reduce waste, remove plastic and fight …": and closes a list, so the members
// set off by commas before its nearest partner belong to it as well.
function earlierMembers(analysis, connector, leftStart) {
  const siblings = analysis.units.filter((unit) => unit.id !== connector.id && !unit.connector && unit.role && unit.parentId === connector.parentId)
  const tokens = analysis.tokens
  const members = []
  let current = siblings.find((unit) => firstToken(unit) === leftStart)
  while (current) {
    const start = firstToken(current)
    if (tokens[start - 1]?.text !== ',') break
    const previous = siblings.filter((unit) => unit.role === current.role && unit.form === current.form && firstToken(unit) < start).sort(byFirstToken).at(-1)
    if (!previous) break
    const end = Math.max(...coverage(analysis, previous.id)) + 1
    // Objects may follow an earlier verb; any other member must reach the comma itself.
    const verbs = ['predicate', 'nonfinite-verb'].includes(current.role)
    const between = tokens.slice(end, start)
    if (between.some((token) => /^([;:.!?—]|and|or|but|nor)$/i.test(token.text)) || !verbs && between.length !== 1) break
    if (verbs && siblings.some((unit) => ['subject', 'dummy-subject'].includes(unit.role) && firstToken(unit) >= end && firstToken(unit) < start)) break
    members.unshift(partStart(unitText(analysis, previous)))
    current = previous
  }
  return members
}

const LEAD_WORDS = new Set(['not', 'to', 'the', 'a', 'an', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'as', 'that', 'and', 'or', 'but',
  'my', 'your', 'his', 'her', 'its', 'our', 'their', 'this', 'these', 'those', 'how', 'what', 'which', 'whether', 'very', 'more', 'most'])
const HELPERS = /^(can|could|will|would|shall|should|may|might|must|can[’']t|cannot|couldn[’']t|won[’']t|wouldn[’']t|shouldn[’']t|[’'](?:ll|d)|not)$/i
const PASSING = /^(then|still|also|even|often|later|probably|maybe|perhaps|just|now|always|never|finally|eventually|immediately)$/i

// "are not overstuffing … or contributing …": the first word alone would pair are with
// contributing, so a verb group that opens with a helper is named whole.
const GROUP_OPENER = /^(am|is|are|was|were|be|been|being|have|has|had|having|[’'](?:m|re|s|ve|d|ll))$/i
const GROUP_WORDS = 4
// -ly words that open a noun phrase rather than a verb group.
const NOT_ADVERB = /^(only|early|family|daily|weekly|monthly|yearly|friendly|lovely|lonely|elderly|likely|unlikely|costly|deadly|lively|orderly|silly|ugly|holy|curly|assembly|supply|reply|ally|july|italy|fly|jelly|belly|bully|rally)$/i

function verbGroupAt(analysis, index) {
  return analysis.units.find((unit) => ['predicate', 'nonfinite-verb'].includes(unit.role) && unit.spans[0].start <= index && index < unit.spans[0].end)
}

// "can find … and schedule …": can serves both, so the pair is find / schedule;
// "and then left" is joined at left. The lit words keep every one of them.
function pairStarts(analysis, parts, ranges) {
  const lists = parts.map((part) => part.split(/\s+/))
  const shared = HELPERS.test(lists[0][0]) && !lists[1].slice(0, 2).some((word) => HELPERS.test(word))
  return lists.map((words, index) => {
    let from = 0
    while (from < words.length - 1 && (PASSING.test(words[from]) || shared && index === 0 && HELPERS.test(words[from]))) from += 1
    // "and ultimately leads", "and soon discovered": an adverb right before the verb is not what is joined.
    if (from === 0 && words.length > 1 && (/^(soon|again)$/i.test(words[0]) || /^[a-z]{3,}ly$/i.test(words[0]) && !NOT_ADVERB.test(words[0]))
      && verbGroupAt(analysis, ranges[index][1]) && !verbGroupAt(analysis, ranges[index][0])) from = 1
    const group = verbGroup(analysis, ranges[index], words.slice(from))
    return group || partStart(words.slice(from).join(' '))
  })
}

function verbGroup(analysis, indexes, words) {
  if (words.length <= 3 || !GROUP_OPENER.test(words[0])) return ''
  const at = indexes.find((index) => analysis.tokens[index].text.toLowerCase() === words[0].toLowerCase())
  if (at === undefined) return ''
  const unit = verbGroupAt(analysis, at)
  if (!unit || unit.spans[0].start !== at) return ''
  // "having lost his mind": the noun of the idiom stands apart, so only its first run is named.
  const run = Array.from({ length: unit.spans[0].end - at }, (_, offset) => at + offset)
  const text = run.length > 1 ? textOfTokenIndexes(analysis, run) : unitText(analysis, unit)
  const length = text.split(/\s+/).length
  if (length < 2 || length > GROUP_WORDS) return ''
  if (run.length > 1 && unit.spans.length > 1) return `${text} …`
  return Math.max(...unit.spans.map((span) => span.end)) > indexes.at(-1) ? text : `${text} …`
}

// Clicking a coordinator highlights both parts in the sentence, so the
// explanation only names where each part starts.
function partStart(whole) {
  // "havoc (混乱": the closing bracket fell outside the part.
  const open = whole.replace(/\s*[(（][^)）]*$/, '')
  // Only the first words are named, so an opening quote would never close.
  const text = /^[“"]/.test(open) && !/[”"]$/.test(open) ? open.slice(1) : open
  const words = text.split(/\s+/)
  if (words.length <= 3) return text
  const keep = LEAD_WORDS.has(words[0].toLowerCase()) ? 2 : 1
  return `${words.slice(0, keep).join(' ')} …`
}

// "But that's not …", "“And the reason …": nothing of its own sentence stands before it.
function opensSentence(analysis, connector) {
  return analysis.tokens.slice(0, firstToken(connector)).every((token) => token.kind === 'punct')
}
const OPENER_SENSE = { but: '，表示转折', yet: '，表示转折', so: '，表示结果' }
const PAIR_SENSE = [
  [/^not (only|just|merely|simply)\b/i, '不只是前者，还有后者'],
  [/^not\b.*\bbut\b/i, '不是前者，而是后者'],
  [/^rather than$/i, '取前者，不取后者'],
  [/^(but|yet)$/i, '表示转折'],
]

function connectorDescription(analysis, connector, brief = false) {
  const text = unitText(analysis, connector)
  const target = connectorTarget(analysis, connector)
  const ranges = connectorParts(analysis, connector)
  const parts = ranges.map(indexes => textOfTokenIndexes(analysis, indexes))
  // Two whole clauses are lit in the sentence; their first words alone (The … / it …) say nothing.
  if (parts.length === 2 && brief && !connector.parentId) return '连接前后两句'
  if (parts.length === 2) {
    const whole = connector.connector === 'coordinator' && brief && ranges.every((indexes) => {
      const inside = new Set(indexes)
      return ['subject', 'predicate'].every((role) => analysis.units.some((unit) => unit.role === role && unit.layerId === connector.layerId && inside.has(firstToken(unit))))
    })
    if (whole) return '连接前后两句'
    const [first, second] = brief ? pairStarts(analysis, parts, ranges) : parts
    const earlier = brief && connector.connector === 'coordinator' ? earlierMembers(analysis, connector, ranges[0][0]) : []
    if (earlier.length > 0) {
      const line = [...earlier, first, second].join(' / ')
      if (fitsLine(line)) return line
    }
    return connector.connector === 'coordinator'
      ? (/^but$/i.test(text.trim()) && analysis.tokens[ranges[0][0] - 1]?.text.toLowerCase() === 'not'
        ? `不是 ${first}，而是 ${second}` : `${brief ? '' : '并列：'}${first} / ${second}`)
      : `as … as …：比较内容 ${parts[0]}；比较对象 ${parts[1]}`
  }
  // Without a recorded range the line stays empty: the title still names the
  // connector kind, and admitting a gap only reads as unfinished.
  if (connector.connector === 'coordinator') {
    if (opensSentence(analysis, connector)) return `承接上一句${OPENER_SENSE[text.toLowerCase()] || ''}`
    if (target.id !== connector.id) return `${text} 连接${unitDisplayLabel(analysis, target)}`
    // "sun and weather conditions": the words it joins are not units of their own.
    const holder = indexUnits(analysis).get(connector.parentId)
    if (holder && holder.form !== 'clause') return '连接前后并列的词'
    // "how and when …": two leading words side by side, neither a unit of its own.
    const [left, right] = [analysis.tokens[connector.spans[0].start - 1], analysis.tokens[connector.spans.at(-1).end]].map((token) => token?.text || '')
    if (LEADING_WORD.test(left) && LEADING_WORD.test(right)) return `${left} / ${right}`
    return PAIR_SENSE.find(([words]) => words.test(text))?.[1] || ''
  }
  if (isComparisonConnector(analysis, connector)) return `${text} 用于比较结构`
  if (target.id === connector.id) return ''
  const words = brief && target.role === 'attributive' ? outgoing(analysis, target, 'modifies')?.to : null
  if (words?.length === 1 && connector.role && connector.connector.startsWith('relative')) {
    // "…, which I perceived as a problem": which stands for everything said before it.
    const covered = coverage(analysis, words[0])
    const whole = analysis.units.some((unit) => unit.role === 'predicate' && unit.spans.every((span) => covered.has(span.start) && covered.has(span.end - 1)))
    const said = `${text} 指${whole ? opensBefore(analysis, target) ? '后面说的整件事' : '前面说的整件事' : ` ${briefText(unitTrunkText(analysis, words[0]))}`}，在从句中作${roleLabel(connector.role)}`
    if (!/\s/.test(text) && connector.connector === 'relative-pronoun' && fitsLine(said)) return said
  }
  if (brief && NOUN_CLAUSE_ROLES.includes(target.role)) {
    const link = clauseLink(analysis, target, text)
    if (link) return `${text} ${link}，不作成分`
    if (connector.role) return `${text} 在从句中作${roleLabel(connector.role)}`
  }
  const lead = `${text} 引导${clauseTitleLabel(target)}`
  return connector.role ? `${lead}，在从句中作${roleLabel(connector.role)}` : lead
}

// A link word is never left without a word of its own: "how to use …", "both A and B are …",
// or one when shared by two joined clauses.
function plainConnectorJob(analysis, connector) {
  const units = indexUnits(analysis)
  const text = unitText(analysis, connector)
  if (connector.connector === 'coordinator') return connector.spans.length > 1 ? '成对使用，连接并列的两部分' : '连接前后并列的部分'
  const roots = new Set(analysis.rootClauseIds)
  // The outermost unit this word opens, short of the whole sentence.
  let host = null
  for (let up = units.get(connector.parentId); up && !roots.has(up.id) && (!host || firstToken(up) === firstToken(connector) && host.form !== 'clause'); up = units.get(up.parentId)) host = up
  const joined = host?.form === 'coordination' && analysis.units.some((unit) => unit.parentId === host.id && unit.form === 'clause')
  const clause = host?.form === 'clause' || joined
  if (connector.role) {
    const where = host?.form === 'infinitive' ? '不定式' : clause ? '从句' : '句'
    const job = `在${where}中作${roleLabel(connector.role)}`
    return clause ? `${text} 引导${clauseTitleLabel({ ...host, form: 'clause' })}，${job}` : `${text} ${job}`
  }
  if (clause) return `${text} 引导${clauseTitleLabel({ ...host, form: 'clause' })}`
  if (CLAUSE_LINKS[text.toLowerCase()]) return `${text} ${CLAUSE_LINKS[text.toLowerCase()]}`
  return host?.role ? `${text} 和后面的词一起作${roleLabel(host.role)}` : ''
}

// The chip text above a unit: 系动词 and 直接宾语 come from the unit's
// neighbours, 并列宾语 ② from its coordination group.
export function unitDisplayLabel(analysis, unitOrId) {
  const unit = typeof unitOrId === 'string' ? indexUnits(analysis).get(unitOrId) : unitOrId
  if (!unit) return ''
  if (unit.connector) {
    // Only "of which" itself is 介词＋关系代词; in "many of which" the first word is not a preposition.
    const label = isComparisonConnector(analysis, unit) ? '比较标记'
      : unit.connector === 'relative-pronoun' && unit.spans[0].end - unit.spans[0].start === 2 && connectorAnchors(analysis, unit)[0] === unit.spans[0].start + 1
        ? obstacleLabel('preposition-relative') : connectorLabel(unit.connector)
    return unit.spans.length > 1 ? `成对${label}` : label
  }
  if (unit.form === 'coordination') return `并列${roleLabel(unit.role)}`
  const parent = unit.parentId ? indexUnits(analysis).get(unit.parentId) : null
  let label = unitChipLabel(unit)
  if (parent?.form === 'coordination' && parent.role === unit.role) {
    const members = analysis.units.filter((other) => other.parentId === parent.id && other.role === unit.role).sort(byFirstToken)
    const position = members.findIndex((other) => other.id === unit.id)
    label = `并列${label} ${CIRCLED[position] || position + 1}`
  } else if (unit.role === 'predicate' && sameLayer(analysis, unit, 'predicative').some((other) => nearest(analysis, other, 'predicate', 'before')?.id === unit.id)) {
    // "It can be tough and takes planning": only can be links; takes is a verb of its own.
    label = '系动词'
  } else if (unit.role === 'object' && unit.form !== 'clause' && sameLayer(analysis, unit, 'indirect-object').length > 0 && !governingPreposition(analysis, unit)) {
    label = '直接宾语'
  }
  // it 占了前面的位置，后面这个才是真的：名字里直接写明。
  if (unit.form !== 'clause' && unit.obstacles?.includes('postponed-subject')) label = label.replace(/^主语/, '真正主语')
  if (unit.form !== 'clause' && unit.obstacles?.includes('postponed-object')) label = label.replace(/^宾语/, '真正宾语')
  const marks = unit.marks || []
  if (marks.includes('direct-speech')) label = `${label}（${markLabel('direct-speech')}）`
  if (marks.includes('explanatory')) label = markLabel('explanatory')
  if (marks.includes('emphasized')) label = `${label}·${markLabel('emphasized')}`
  if (unit.role === 'predicate' && unit.obstacles?.includes('passive')) label = `${label}（被动）`
  return label
}

export function restoreSegments(analysis, restore) {
  return restoreDisplay(analysis.source.sentenceText, analysis.tokens, restore.segments)
}

export function restoreText(analysis, restore) {
  return restoreSegments(analysis, restore).map((segment) => `${segment.spaceBefore ? ' ' : ''}${segment.text}`).join('')
}

function translationText(unit) {
  return (unit?.translationRanges || []).map((range) => range.quote).join('')
}

export function mainFocus(analysis) {
  const primary = primaryUnits(analysis)
  const primaryIds = new Set(primary.map((unit) => unit.id))
  const relations = analysis.relations.filter((relation) => (
    relation.kind === 'subject-predicate'
    && primaryIds.has(relation.from)
    && relation.to.every((id) => primaryIds.has(id))
  ))
  const tokens = new Set()
  for (const unit of primary) {
    for (const token of trunkTokenIndexes(analysis, unit)) tokens.add(token)
  }
  const trunkZh = primary.reduce((text, unit) => {
    if (text === null) return null
    const source = unit.role === 'object'
      ? analysis.units.find((child) => child.role === 'head' && child.parentId === unit.id) || null
      : unit
    const quote = translationText(source)
    if (!source || !quote) return null
    return text + quote
  }, '')
  return {
    primary,
    relations,
    trunkText: textOfTokenIndexes(analysis, tokens),
    trunkZh: trunkZh || null,
  }
}

function summaryBlocks(analysis) {
  const roots = new Set(analysis.rootClauseIds)
  const primaryIds = new Set(primaryUnits(analysis).map((unit) => unit.id))
  return analysis.units.filter((unit) => {
    if (primaryIds.has(unit.id)) return false
    const structural = unit.form === 'clause' || isNonfiniteForm(unit.form) || unit.role === 'adverbial'
    if (!structural) return false
    return (unit.layerId && roots.has(unit.layerId)) || (unit.parentId && primaryIds.has(unit.parentId))
  }).sort(byFirstToken)
}

function blockRelation(analysis, unit) {
  const relation = analysis.relations.find((item) => (
    item.from === unit.id && (item.kind === 'modifies' || item.kind === 'complements') && item.to.length > 0
  ))
  if (!relation) return null
  const target = indexUnits(analysis).get(relation.to[0])
  const text = unitTrunkText(analysis, target)
  if (relation.kind === 'complements') return { prefix: '补充 ', text, targetId: target.id }
  if (target.role === 'predicate') return { prefix: '说明 ', text, targetId: target.id }
  return { prefix: '修饰 ', text, targetId: target.id }
}

function containedStructures(analysis, unit) {
  return analysis.units
    .filter((child) => child.parentId === unit.id && (child.form === 'clause' || isNonfiniteForm(child.form)))
    .sort(byFirstToken)
}

export function structureSummarySegments(analysis) {
  const focus = mainFocus(analysis)
  const segments = [
    { text: '主干：', unitId: null, lang: 'zh' },
    { text: focus.trunkText, unitId: null, lang: 'en' },
  ]
  if (focus.trunkZh) {
    segments.push(
      { text: '（', unitId: null, lang: 'zh' },
      { text: focus.trunkZh, unitId: null, lang: 'zh' },
      { text: '）', unitId: null, lang: 'zh' },
    )
  }
  for (const block of summaryBlocks(analysis)) {
    segments.push({ text: '｜', unitId: null, lang: 'sep' })
    const relation = blockRelation(analysis, block)
    const label = unitChipLabel(block)
    if (!relation) {
      segments.push({ text: label, unitId: block.id, lang: 'zh' })
    } else {
      const head = label.endsWith('）') ? `${label}${relation.prefix}` : `${label} ${relation.prefix}`
      segments.push({ text: head, unitId: block.id, lang: 'zh' })
      segments.push({ text: relation.text, unitId: block.id, lang: 'en' })
    }
    const children = containedStructures(analysis, block)
    if (children.length > 0) {
      segments.push({ text: '，内含', unitId: block.id, lang: 'zh' })
      children.forEach((child, index) => {
        if (index > 0) segments.push({ text: '、', unitId: null, lang: 'sep' })
        segments.push({ text: unitChipLabel(child), unitId: child.id, lang: 'zh' })
      })
    }
  }
  return segments
}

export function structureSummary(analysis) {
  return structureSummarySegments(analysis).map((segment) => segment.text).join('')
}

export function layerLabel(analysis, unit) {
  if (!unit.layerId || analysis.rootClauseIds.includes(unit.layerId)) return '主句'
  const layer = indexUnits(analysis).get(unit.layerId)
  if (!layer) return '主句'
  if (layer.form === 'clause') return `${clauseTitleLabel(layer)}内`
  if (isLayerForm(layer.form)) return `${unitTitleLabel(layer)}内`
  return '主句'
}

export function focusView(analysis, unitId) {
  const units = indexUnits(analysis)
  const focused = units.get(unitId)
  const relations = analysis.relations.filter((relation) => relation.from === unitId || relation.to.includes(unitId))
  const relatedIds = new Set()
  for (const relation of relations) {
    if (relation.from !== unitId) relatedIds.add(relation.from)
    for (const id of relation.to) if (id !== unitId) relatedIds.add(id)
  }
  return {
    focused,
    related: analysis.units.filter((unit) => relatedIds.has(unit.id)),
    relations,
    connectorOf: focused?.form === 'clause'
      ? analysis.units.find((unit) => unit.connector && connectorTarget(analysis, unit).id === unitId) || null
      : null,
    layerLabel: focused ? layerLabel(analysis, focused) : '主句',
  }
}

export function siblings(analysis, unitId) {
  const unit = indexUnits(analysis).get(unitId)
  if (!unit) return []
  return analysis.units.filter((item) => item.parentId === unit.parentId).sort(byFirstToken)
}

export function next(analysis, unitId) {
  const list = siblings(analysis, unitId)
  const index = list.findIndex((unit) => unit.id === unitId)
  return index >= 0 && index < list.length - 1 ? list[index + 1].id : null
}

export function prev(analysis, unitId) {
  const list = siblings(analysis, unitId)
  const index = list.findIndex((unit) => unit.id === unitId)
  return index > 0 ? list[index - 1].id : null
}

export function parentOf(analysis, unitId) {
  const units = indexUnits(analysis)
  const seen = new Set([unitId])
  let current = units.get(unitId)?.parentId || null
  while (current) {
    if (seen.has(current) || analysis.rootClauseIds.includes(current)) return 'main'
    seen.add(current)
    const parent = units.get(current)
    if (parent && isLayerForm(parent.form)) return current
    current = parent?.parentId || null
  }
  return 'main'
}

export function firstChild(analysis, unitId) {
  const children = analysis.units.filter((unit) => unit.parentId === unitId).sort(byFirstToken)
  return children[0]?.id || null
}

export function moveFocus(analysis, focus, key) {
  if (focus.kind === 'main') {
    if (key === 'ArrowRight' || key === 'ArrowDown') {
      const child = firstChild(analysis, analysis.rootClauseIds[0])
      return child ? { kind: 'unit', unitId: child } : focus
    }
    return focus
  }
  const id = focus.unitId
  if (key === 'ArrowRight') {
    const idNext = next(analysis, id)
    return idNext ? { kind: 'unit', unitId: idNext } : focus
  }
  if (key === 'ArrowLeft') {
    const idPrev = prev(analysis, id)
    return idPrev ? { kind: 'unit', unitId: idPrev } : focus
  }
  if (key === 'ArrowUp') {
    const parent = parentOf(analysis, id)
    return parent === 'main' ? { kind: 'main' } : { kind: 'unit', unitId: parent }
  }
  if (key === 'ArrowDown') {
    const child = firstChild(analysis, id)
    return child ? { kind: 'unit', unitId: child } : focus
  }
  if (key === 'Home' || key === 'End') {
    const list = siblings(analysis, id)
    const target = key === 'Home' ? list[0] : list[list.length - 1]
    return target ? { kind: 'unit', unitId: target.id } : focus
  }
  return focus
}

function line(label, text, unitIds = []) {
  return { label, text, unitIds }
}

function counterparts(analysis, unit, relationKind, wantRole) {
  const found = []
  for (const relation of analysis.relations) {
    if (relation.kind !== relationKind) continue
    const ends = [relation.from, ...relation.to]
    if (!ends.includes(unit.id)) continue
    for (const id of ends) {
      if (id === unit.id) continue
      const other = indexUnits(analysis).get(id)
      if (!wantRole || other?.role === wantRole) found.push(other)
    }
  }
  return found.filter(Boolean)
}

function outgoing(analysis, unit, kind) {
  return analysis.relations.find((relation) => relation.kind === kind && relation.from === unit.id) || null
}

// A target that contains the unit itself ("…, which surprised everyone"
// pointing at its whole sentence) has no separate stretch to point at.
export function enclosesUnit(analysis, targetId, unitId) {
  const outer = coverage(analysis, targetId)
  const inner = coverage(analysis, unitId)
  return inner.size > 0 && [...inner].every(index => outer.has(index))
}

// A relative clause whose antecedent is not a noun (a phrase, or the whole
// sentence before it) is easily misread as modifying the nearest noun.
function unusualAntecedent(analysis, unit) {
  if (unit.role !== 'attributive' || unit.form !== 'clause') return ''
  const relation = outgoing(analysis, unit, 'modifies')
  if (relation?.to.length !== 1) return ''
  const target = indexUnits(analysis).get(relation.to[0])
  if (!target) return ''
  if (enclosesUnit(analysis, target.id, unit.id)) return opensBefore(analysis, unit) ? '后面整句' : '前面整句'
  return target.form === 'word' || target.form === 'phrase' ? '' : ` ${briefText(unitText(analysis, target))}`
}

// "As scientists say, the change …": the clause comes first, so what as stands for is still ahead.
// "…, and as is customary, the question …": nothing of the clause it speaks about comes earlier.
function opensBefore(analysis, unit) {
  const isWord = (index) => analysis.tokens[index].kind !== 'punct'
  const said = [...coverage(analysis, outgoing(analysis, unit, 'modifies')?.to[0] || '')].filter((index) => isWord(index) && !coverage(analysis, unit.id).has(index))
  if (said.length > 0) return said.every((index) => index > firstToken(unit))
  return analysis.tokens.slice(0, firstToken(unit)).every((token) => token.kind === 'punct')
}

function clauseRelationLabel(unit, target) {
  if (unit.role === 'appositive' || target?.role === 'predicate') return '说明'
  if (unit.role === 'adverbial' && target?.role === 'predicate') return '说明'
  const relation = unit.__relationKind
  if (relation === 'complements') return '补充说明'
  return '修饰'
}

function mainExplanation(analysis) {
  const lines = []
  const grouped = analysis.rootClauseIds.length > 1
  analysis.rootClauseIds.forEach((rootId, index) => {
    if (grouped) lines.push(line(`主句${CN_NUMERALS[index] || index + 1}`, '', [rootId]))
    const primary = primaryUnits(analysis).filter((unit) => unit.layerId === rootId)
    for (const role of PRIMARY_ROLES) {
      const units = primary.filter((unit) => unit.role === role)
      if (units.length === 0) continue
      lines.push(line(
        roleLabel(role),
        units.map((unit) => unitText(analysis, unit)).join('、'),
        units.map((unit) => unit.id),
      ))
    }
  })
  return {
    title: '主句',
    lines,
    obstacles: [],
    restores: [],
    uncertain: false,
  }
}

function unitExplanation(analysis, unitId) {
  const unit = indexUnits(analysis).get(unitId)
  const view = focusView(analysis, unitId)
  const lines = []
  if (unit.role === 'subject') {
    const predicates = counterparts(analysis, unit, 'subject-predicate', 'predicate')
    if (predicates.length > 0) {
      lines.push(line('对应谓语', predicates.map((item) => unitText(analysis, item)).join('、'), predicates.map((item) => item.id)))
    }
  } else if (unit.role === 'predicate') {
    const subjects = counterparts(analysis, unit, 'subject-predicate', 'subject')
    if (subjects.length > 0) {
      lines.push(line('对应主语', subjects.map((item) => unitText(analysis, item)).join('、'), subjects.map((item) => item.id)))
    }
  } else if (unit.role === 'head') {
    const modifiers = analysis.relations
      .filter((item) => (item.kind === 'modifies' || item.kind === 'complements') && item.to.includes(unit.id))
      .map((item) => item.from)
    if (modifiers.length > 0) {
      lines.push(line('被修饰', modifiers.map((id) => unitTrunkText(analysis, id)).join('、'), modifiers))
    }
  }

  if (unit.form === 'clause') {
    const relation = analysis.relations.find((item) => (
      item.from === unit.id && (item.kind === 'modifies' || item.kind === 'complements')
    ))
    if (relation?.to.length) {
      const target = indexUnits(analysis).get(relation.to[0])
      const label = relation.kind === 'complements'
        ? '补充说明'
        : clauseRelationLabel({ ...unit, __relationKind: relation.kind }, target)
      lines.push(line(label, relation.to.map((id) => unitTrunkText(analysis, id)).join('、'), relation.to))
    }
  }

  if (isNonfiniteForm(unit.form) && unit.role !== 'predicate') {
    lines.push(line('所作成分', adverbialRoleLabel(unit), []))
    const relation = analysis.relations.find((item) => (
      item.from === unit.id && (item.kind === 'modifies' || item.kind === 'complements')
    ))
    if (relation?.to.length) {
      lines.push(line('作用对象', relation.to.map((id) => unitText(analysis, id)).join('、'), relation.to))
    }
  }

  const connector = unit.connector ? unit : view.connectorOf
  const connected = connector ? connectorDescription(analysis, connector) : ''
  if (connected) lines.push(line('连接', connected, [connector.id]))

  const reference = outgoing(analysis, unit, 'refers-to')
  if (reference?.to.length) {
    lines.push(line('指代', reference.to.map((id) => unitTrunkText(analysis, id)).join('、'), reference.to))
  }

  const logical = outgoing(analysis, unit, 'logical-subject')
  if (logical?.to.length) {
    lines.push(line('逻辑主语', logical.to.map((id) => unitText(analysis, id)).join('、'), logical.to))
  }

  if (isNonfiniteForm(unit.form) && unit.role !== 'predicate') {
    lines.push(line('形式', `${formLabel(unit.form)}短语`, []))
  } else if (unit.form === 'clause') {
    const guide = view.connectorOf
    lines.push(line('形式', guide ? `从句，由 ${unitText(analysis, guide)} 引导` : '从句', guide ? [guide.id] : []))
  }

  return {
    title: `${unitTitleLabel(unit)} · ${view.layerLabel}`,
    lines,
    note: unit.noteZh,
    obstacles: (unit.obstacles || []).map(obstacleLabel),
    restores: analysis.restores
      .filter((restore) => restore.unitId === unit.id)
      .map((restore) => ({
        kindLabel: RESTORE_KIND_LABELS[restore.kind],
        segments: restoreSegments(analysis, restore),
      })),
    uncertain: view.relations.some((relation) => relation.certainty === 'uncertain'),
  }
}

export function explanation(analysis, focus) {
  if (!focus || focus.kind === 'main' || focus === 'main') return mainExplanation(analysis)
  return unitExplanation(analysis, focus.unitId || focus)
}

// One-line rules for the difficulty bubble. A model note wins for the types
// whose meaning depends on the sentence (collocations, negation, separation).
const DIFFICULTY_RULES = {
  fronting: '成分提到句首，读时放回原位',
  inversion: '谓语或助动词放到了主语前',
  'full-inversion': '整个谓语放到了主语前',
  'partial-inversion': '只把助动词提到主语前',
  cleft: '强调句型，去掉 it is/was … that，句子照样完整',
  ellipsis: '省略了上文已有或能推知的词',
  gapping: '省去了与前一分句相同的谓语',
  passive: '',
  subjunctive: '这里表达假设、愿望或要求，不能直接当作事实陈述',
  'subjunctive-present': '这里假设现在的情况有所不同，过去式不一定表示过去时间',
  'subjunctive-past': '这里假设过去发生了另一种情况，结果也可能不同',
  'subjunctive-future': '这里假设将来可能出现的情况，尚不能断定结果',
  parenthesis: '插在句中的补充，可以先跳过再读',
  'dummy-it': 'it 作形式主语，真正的主语在后面',
  'postponed-subject': '真正的主语，用 it 代替后放到后面',
  'dummy-object': 'it 作形式宾语，真正的宾语在后面',
  'postponed-object': '真正的宾语，用 it 代替后放到后面',
  split: '谓语被隔开，几段合起来才完整',
  separation: '被别的成分隔开，要连起来读',
  collocation: '',
  negation: '注意否定的范围',
  'partial-negation': '部分否定：并非都……',
  'total-negation': '全部否定：都不……',
  'double-negation': '双重否定表示肯定',
  'transferred-negation': '否定转移：意思上否定的是从句',
  'implied-negation': '形式肯定，意思否定',
  comparison: '比较结构',
  'as-comparison': 'as＋原级＋as：和……一样',
  comparative: '比较级＋than：比……更',
  'multiple-comparison': '倍数＋as…as / 倍数＋比较级＋than',
  'double-comparative': 'the＋比较级…，the＋比较级…：越……越……',
}

const NOTE_FIRST = new Set([
  'ellipsis', 'gapping', 'separation', 'collocation', 'idiom', 'metaphor', 'rare-sense', 'negation', 'partial-negation', 'total-negation',
  'double-negation', 'transferred-negation', 'implied-negation',
  'subjunctive', 'subjunctive-present', 'subjunctive-past', 'subjunctive-future',
  'comparison', 'as-comparison', 'comparative', 'multiple-comparison', 'double-comparative',
])

// Recognition is retained even when it does not warrant a standing badge.
// Basic constructions need a sentence-specific reason to become a reading obstacle.
const ON_DEMAND_OBSTACLES = new Set([
  'comparison', 'as-comparison', 'comparative', 'multiple-comparison',
  'ellipsis', 'passive', 'parenthesis', 'fronting', 'negation', 'total-negation',
])
const PRIORITY_OBSTACLES = new Set([
  'subjunctive', 'subjunctive-present', 'subjunctive-past', 'subjunctive-future',
  'inversion', 'full-inversion', 'partial-inversion', 'gapping', 'split', 'separation',
  'partial-negation', 'double-negation', 'transferred-negation', 'implied-negation', 'double-comparative',
])

function teachingAttention(unit, obstacle) {
  if (PRIORITY_OBSTACLES.has(obstacle)) return 'priority'
  if (unit.focusObstacles?.includes(obstacle) && unit.noteZh) return 'priority'
  return ON_DEMAND_OBSTACLES.has(obstacle) ? 'on-demand' : 'hint'
}

const RESTORE_FOR = {
  fronting: ['normal-order'],
  inversion: ['normal-order'],
  'full-inversion': ['normal-order'],
  'partial-inversion': ['normal-order'],
  split: ['normal-order'],
  cleft: ['normal-order'],
  ellipsis: ['ellipsis'],
  gapping: ['ellipsis'],
  'preposition-relative': ['antecedent'],
  'double-comparative': ['rewrite', 'normal-order'],
}

export function fitsLine(text) {
  return lineWidth(text) <= LIMITS.noteLine
}

function ancestors(analysis, unit) {
  const units = indexUnits(analysis)
  const list = []
  const seen = new Set([unit.id])
  let current = unit.parentId ? units.get(unit.parentId) : null
  while (current && !seen.has(current.id)) {
    list.push(current)
    seen.add(current.id)
    current = current.parentId ? units.get(current.parentId) : null
  }
  return list
}

// 引号里的原话前面本来就没有 that，不说「省略」。
function directSpeech(analysis, unit) {
  return [unit, ...ancestors(analysis, unit)].some((item) => item.marks?.includes('direct-speech'))
}

function quotedLayer(analysis, unit) {
  const layerId = unit.form === 'clause' ? unit.id : unit.layerId
  return analysis.units.some((other) => other.layerId === layerId && other.marks?.includes('direct-speech'))
}

// Older payloads can carry the same stock definition as a model note.
// Keep concrete explanations, but do not fill the detail area with a definition.
function meaningfulUnitNote(unit) {
  const note = unit.noteZh || ''
  if (unit.obstacles?.includes('passive')
    && /^(?:被动(?:语态)?[：:，,]?)?主语是动作的?承受者[。.!！]?$/.test(note.trim())) return ''
  return note
}

function difficultyRule(analysis, unit, obstacle) {
  if (obstacle === 'passive') return meaningfulUnitNote(unit)
  if (unit.noteZh && NOTE_FIRST.has(obstacle)) return unit.noteZh
  if (obstacle === 'full-inversion' && quotedLayer(analysis, unit)) return '直接引语之后，引述句常整体倒装'
  // What was written about these very words beats the line that fits every sentence.
  // A note that only says where the insertion sits is told better by the two words it parts (Angela 后面接 says).
  const placeOnly = obstacle === 'parenthesis' && /^(?:插在|介绍|说明|修饰)[^；]*$/.test(unit.noteZh || '') && concreteRule(analysis, unit, obstacle)
  const inverted = /inversion$/.test(obstacle) && /主语/.test(unit.noteZh || '') && fitsLine(unit.noteZh)
  if (obstacle === 'partial-inversion' && inverted) return unit.noteZh
  // 稿子点了主语的名，或者另外提醒了别认错什么（Put 不是祈使句；…），就用稿子的；只说「主语在后面」的不如程序说得具体。
  if (inverted && (/不是|：/.test(unit.noteZh) || namesLateSubject(analysis, unit))) return unit.noteZh
  if (['parenthesis', 'fronting'].includes(obstacle) && !placeOnly && meaningfulUnitNote(unit)) return unit.noteZh
  // 说得出具体的词就说具体的词，同一句话不在每张卡上重复。
  const concrete = concreteRule(analysis, unit, obstacle)
  if (concrete && obstacle === 'full-inversion' && unit.noteZh && !inverted && fitsLine(`${concrete}；${unit.noteZh}`)) return `${concrete}；${unit.noteZh}`
  if (concrete) return concrete
  if (inverted) return unit.noteZh
  if (obstacle === 'preposition-relative') {
    const words = unitText(analysis, unit)
    const target = outgoing(analysis, unit, 'refers-to')?.to[0]
    const role = unit.role ? `，在从句中作${roleLabel(unit.role)}` : ''
    const full = target ? `${words.split(' ').at(-1)} 指 ${unitTrunkText(analysis, target)}${role}` : ''
    if (full && fitsLine(full)) return full
    return `${words} 整体引导从句${role}`
  }
  if (obstacle === 'cleft') {
    const frame = cleftFrame(analysis, unit)
    // 否定、疑问的强调句去掉框架就变了意思，不说「去掉以后照样完整」。
    const own = unit.layerId ? unitText(analysis, analysis.units.find((item) => item.id === unit.layerId)) : ''
    // 只看被强调部分前面的框架：it was … that 里面自己带的 it wasn’t 不算。
    const ahead = own && analysis.units.find((item) => item.id === unit.layerId)
      ? analysis.tokens.slice(firstToken(analysis.units.find((item) => item.id === unit.layerId)), firstToken(unit) + 1).map((token) => token.text).join(' ') : ''
    if (/\bit (?:was|is)(?: ?n[’']t|,? not)\b/i.test(ahead)) {
      // "It is not only time that …": not 已经由「否定的是」说了，不再念一遍。
      // "It was not until … that …" is met as one phrase, and learnt as one.
      if (/^(not )?until\b/i.test(unitText(analysis, unit))) return '强调句型 not until：直到……才……'
      const denied = `强调句型，否定的是 ${unitText(analysis, unit).replace(/^not\s+/i, '')}`
      return fitsLine(denied) ? denied : '强调句型，否定的是被强调的部分'
    }
    const asked = /\b(is|was) it that\b/i.exec(own)
    if (asked) return `强调句型的疑问说法，${asked[1].toLowerCase()} it that 只起强调作用`
    const next = analysis.tokens[Math.max(...unit.spans.map((span) => span.end))]?.text || ''
    // "Was it really just yesterday that I …?": the that is there, right after the stressed words.
    const opened = /\b(is|was) it\b/i.exec(ahead)
    if (opened && /^(that|who|whom|which)$/i.test(next)) return `强调句型的疑问说法，${opened[1].toLowerCase()} it … ${next.toLowerCase()} 只起强调作用`
    if (!frame && /\b(?:is|was) it\b/i.test(own)) return '强调句型的疑问说法，后面省了 that'
    if (!frame && /\bit (?:is|was)\b/i.test(own) && !/^(that|who|whom|which)$/i.test(next)) return '强调句型，后面省了 that；去掉 it is/was，句子照样完整'
    const full = frame ? `强调句型，去掉 ${framePieces(analysis, frame)}，句子照样完整` : ''
    if (full && fitsLine(full)) return full
  }
  if (obstacle === 'comparative' && /\bless\b/i.test(unitText(analysis, unit))) return 'less … than：比……少，或者不如……'
  if (obstacle === 'comparative' && /\bfewer\b/i.test(unitText(analysis, unit))) return 'fewer … than：比……少'
  return DIFFICULTY_RULES[obstacle] || unit.noteZh || ''
}

function lateSubject(analysis, unit) {
  return analysis.units.filter((other) => other.layerId === unit.layerId && other.role === 'subject' && firstToken(other) > firstToken(unit)).sort(byFirstToken)[0]
}

function namesLateSubject(analysis, unit) {
  const subject = lateSubject(analysis, unit)
  return Boolean(subject) && unitTrunkText(analysis, subject).split(/[^A-Za-z]+/).some((word) => word.length > 2 && !/^the$/i.test(word) && unit.noteZh.includes(word))
}

// 每张卡都一样的那几句，换成这一句里真有的词；放不下或认不准时仍用固定说法。
function concreteRule(analysis, unit, obstacle) {
  const layer = analysis.units.filter((other) => other.layerId === unit.layerId)
  const at = firstToken(unit)
  const brief = (other) => briefText(unitTrunkText(analysis, other)).replace(/(\s*[,，])+$/, '')
  const fit = (text) => (text && fitsLine(text) ? text : '')
  if (obstacle === 'full-inversion') {
    const subject = lateSubject(analysis, unit)
    return subject ? fit(`主语在后面，是 ${brief(subject)}`) : ''
  }
  if (obstacle === 'partial-inversion' && /^(am|is|are|was|were)$/i.test(unitText(analysis, unit))) {
    // "neither were the good old days": the only verb is be itself; "are you asked": be is a helper.
    if (!layer.some((other) => other.role === 'predicate' && other.id !== unit.id && firstToken(other) > at)) return `be 动词 ${unitText(analysis, unit)} 提到了主语前`
  }
  if (obstacle === 'split' && unit.spans.length > 1) return fit(`合起来读：${framePieces(analysis, unit)}`)
  if (obstacle === 'parenthesis') {
    const host = [unit, ...ancestors(analysis, unit)].find((other) => other.role === 'subject')
    const home = host ? analysis.units.filter((other) => other.layerId === host.layerId) : layer
    const verb = home.filter((other) => other.role === 'predicate' && firstToken(other) > at).sort(byFirstToken)[0]
    const subject = host || home.filter((other) => other.role === 'subject' && firstToken(other) < at).sort(byFirstToken).at(-1)
    // 主语和插入的话之间已经有动词了，就不是把主谓隔开。
    if (!verb || !subject || home.some((other) => other.role === 'predicate' && firstToken(other) > firstToken(subject) && firstToken(other) < at)) return ''
    // 插在主语里面的（speech sounds …, such as “f” and “v”, were），只念它前面那半截。
    // "a flexible, rather than rigid, approach": the phrase goes on after the insertion, so its own next word follows.
    const hostEnd = host && host.id !== unit.id ? Math.max(...coverage(analysis, host.id)) : -1
    const resume = analysis.tokens.findIndex((token, index) => index > Math.max(...coverage(analysis, unit.id)) && index <= hostEnd && token.kind !== 'punct')
    const pause = analysis.tokens.findLastIndex((token, index) => index < at && token.kind !== 'punct')
    if (resume >= 0) return fit(`先跳过这一段：${analysis.tokens[pause].text} 后面接 ${analysis.tokens[resume].text}`)
    const lead = host && host.id !== unit.id ? textOfTokenIndexes(analysis, [...coverage(analysis, host.id)].filter((index) => index < at)).replace(/\s*[,，]$/, '') : ''
    return fit(`先跳过这一段：${lead ? briefText(lead) : brief(subject)} 后面接 ${verbWords(analysis, verb)}`)
  }
  if (obstacle === 'ellipsis' && !unit.noteZh && unit.form === 'clause' && unit.role === 'object'
    && !analysis.units.some((other) => other.parentId === unit.id && other.connector && other.connector !== 'coordinator')
    && !likeLed(analysis, unit)) return '省略了引导词 that'
  return ''
}

function cleftFrame(analysis, unit) {
  return analysis.units.find((item) => item.role === 'cleft-frame' && item.layerId === unit.layerId) || null
}

// "it was … that": the words of each piece, with the gap between them shown.
function framePieces(analysis, frame) {
  return frame.spans.map((span) => textOfTokenIndexes(analysis, Array.from({ length: span.end - span.start }, (_, index) => span.start + index))).join(' … ')
}

function restoreFor(analysis, unit, kinds) {
  if (!kinds) return null
  const layerId = unit.form === 'clause' ? unit.id : unit.layerId
  const fits = (restore) => kinds.includes(restore.kind)
  return analysis.restores.find((restore) => restore.unitId === unit.id && fits(restore))
    || analysis.restores.find((restore) => restore.scopeId === layerId && fits(restore))
    || null
}

// All recognized teaching points, in reading order. A difficulty the
// enclosing unit already names (the ellipsis of "if implemented") is not repeated.
export function teachingPoints(analysis) {
  const items = []
  for (const unit of [...analysis.units].sort(byFirstToken)) {
    const inherited = new Set(ancestors(analysis, unit).flatMap((item) => item.obstacles || []))
    for (const obstacle of unit.obstacles || []) {
      const lexical = isLexicalObstacle(obstacle)
      // 外层那处省略不亮标签时（写稿的人留给里层），里层从句自己的省略照样亮。
      const ownOmission = obstacle === 'ellipsis' && unit.form === 'clause' && teachingAttention(unit, obstacle) !== 'on-demand'
        && ancestors(analysis, unit).every((item) => !item.obstacles?.includes(obstacle) || teachingAttention(item, obstacle) === 'on-demand')
      if ((inherited.has(obstacle) && !lexical && !ownOmission) || !obstacleLabel(obstacle)) continue
      // A generic badge without an actual explanation adds no teaching value.
      if (lexical && (!unit.noteZh || /^(固定搭配|习语|比喻|熟词生义)([，,]?整体理解(意思)?)?$/.test(unit.noteZh.trim()))) continue
      if (lexical && items.some(item => item.obstacle === obstacle
        && item.rule === unit.noteZh
        && JSON.stringify(item.highlightSpans) === JSON.stringify(unit.collocationSpans || unit.spans))) continue
      // A Chinese gloss is not an English parenthetical construction.
      const text = unitText(analysis, unit)
      if (obstacle === 'parenthesis' && /\p{Script=Han}/u.test(text) && !/[a-z]/i.test(text)) continue
      // Ordinary initial time/condition clauses do not need a fronting lesson.
      if (obstacle === 'fronting' && unit.role === 'adverbial' && unit.form === 'clause'
        && !analysis.units.some(item => item.layerId === unit.layerId && item.obstacles.some(value => value.includes('inversion')))) continue
      const restore = restoreFor(analysis, unit, RESTORE_FOR[obstacle])
      // The words the point is about: a phrase's own words, or the it was … that around the emphasized part.
      const words = lexical ? unit.collocationSpans || unit.spans : obstacle === 'cleft' ? cleftFrame(analysis, unit)?.spans : null
      items.push({
        id: `${unit.id}:${obstacle}`,
        unitId: unit.id,
        obstacle,
        label: obstacleLabel(obstacle),
        rule: difficultyRule(analysis, unit, obstacle),
        attention: teachingAttention(unit, obstacle),
        ...(words ? { highlightSpans: words } : {}),
        restoreId: restore?.id || null,
      })
    }
  }
  return items
}

// Navigation visits comprehension obstacles first; labels remain anchored to
// their source words. The original order breaks ties within each priority.
const DIFFICULTIES_SHOWN = 3

export function difficulties(analysis) {
  const points = teachingPoints(analysis)
  const layerOf = (item) => analysis.units.find((unit) => unit.id === item.unitId)?.layerId
  // it 和它指的那一段是同一处难点，只算一处；后面那段自己有胶囊，点得开。
  const paired = (item) => /^postponed-/.test(item.obstacle)
    && points.some((other) => /^dummy-/.test(other.obstacle) && layerOf(other) === layerOf(item))
  const shown = points.filter(item => item.attention !== 'on-demand' && !paired(item))
    .sort((a, b) => Number(b.attention === 'priority') - Number(a.attention === 'priority'))
  if (shown.length <= DIFFICULTIES_SHOWN) return shown
  // 一句最多三枚，多了哪枚都不显眼。先让出词义、搭配那几枚；点到那个词，讲解照样在。
  const rank = (item) => item.attention === 'priority' ? 0 : isLexicalObstacle(item.obstacle) ? 2 : 1
  const kept = new Set([...shown].sort((a, b) => rank(a) - rank(b)).slice(0, DIFFICULTIES_SHOWN))
  return shown.filter((item) => kept.has(item))
}

function unitBody(analysis, unit) {
  // The bubble title already names the connector (并列连词), so the body skips 并列：.
  if (unit.connector) return meaningfulUnitNote(unit) || connectorDescription(analysis, unit, true) || plainConnectorJob(analysis, unit)
  const note = meaningfulUnitNote(unit)
  if (note && !/^位于.+(?:句|短语)(?:内|中)?[。.]?$/.test(note)) return note
  const text = unitText(analysis, unit)
  const marks = unit.marks || []
  // Only what the capsule, lines and lit partner cannot show; a textbook
  // definition that reads the same under every sentence stays out.
  if (marks.includes('infinitive-complex')) return 'for 后的词是不定式的逻辑主语'
  if (unit.form === 'perfect-participle') return '动作先于谓语动作'
  if (unit.role === 'cleft-frame') return '强调句型的框架，去掉后句子照样完整'
  if (unit.role === 'expletive') return 'there be 句型，真正的主语在 be 后'
  if (unit.form === 'clause') {
    const guide = analysis.units.find((item) => item.parentId === unit.id && item.connector)
      || analysis.units.find((item) => item.connector?.startsWith('relative-') && connectorTarget(analysis, item).id === unit.id)
    const words = guide ? unitText(analysis, guide) : ''
    const antecedent = unusualAntecedent(analysis, unit)
    if (guide?.role && antecedent) return `${words} 指代${antecedent}，在从句中作${roleLabel(guide.role)}`
    if (guide?.role) return `${words} 在从句中作${roleLabel(guide.role)}`
    if (words.toLowerCase() === 'that' && ['appositive', 'attributive'].includes(unit.role)) {
      return unit.role === 'appositive' ? 'that 在从句中不作成分，所以是同位语从句' : 'that 在从句中作成分，所以是定语从句'
    }
    const link = guide ? clauseLink(analysis, unit, words) : ''
    if (link && NOUN_CLAUSE_ROLES.includes(unit.role)) return `${words} ${link}，不作成分`
    if (guide) return ''
    // "statues whose heights vary": whose heights is recorded whole, and nothing was left out.
    const whose = unit.role === 'attributive' && analysis.units.find((item) => item.parentId === unit.id && item.role && /^whose\b/i.test(unitText(analysis, item)))
    if (whose) return `${briefText(unitText(analysis, whose))} 在从句中作${roleLabel(whose.role)}`
    if (unit.role === 'attributive') return '省略了关系词'
    // "how beautiful it is", "whose idea it was": the asking word leads a component of the clause.
    const start = firstToken(unit)
    const opener = analysis.tokens[start].text
    if (WH_WORD.test(opener)) {
      const lead = analysis.units.find((item) => item.parentId === unit.id && item.role && !item.connector && firstToken(item) === start)
      return lead ? `${briefText(unitText(analysis, lead))} 在从句中作${roleLabel(lead.role)}` : ''
    }
    // "It was the sort of work …, he told me": no that was ever there to leave out.
    const verb = nearest(analysis, unit, 'predicate', 'before')
    const fronted = unit.role === 'object' && verb && firstToken(verb) > firstToken(unit)
    if (fronted && !quotedLayer(analysis, unit) && !directSpeech(analysis, unit)) return '放到了前面，主句在后面'
    if (unit.role === 'object' && !quotedLayer(analysis, unit) && !directSpeech(analysis, unit) && !NOT_THAT.test(opener) && !likeLed(analysis, unit)) return '省略了引导词 that'
  }
  return ''
}

// The words that open a noun clause without a job inside it. What a subordinator
// says in an adverbial clause (if 表条件) is already in the capsule: 条件状语从句.
const WH_WORD = /^(how|what|which|who|whom|whose|when|where|why|whatever|whichever|whoever|however)$/i
// A missing connector is only called omitted when none of these opens the clause.
// "it feels like [it never ends]": like already opens the clause, no that was left out.
function likeLed(analysis, unit) {
  const start = firstToken(unit)
  return /^like$/i.test(analysis.tokens[start]?.text || '') || /^like$/i.test(analysis.tokens[start - 1]?.text || '')
}

const NOT_THAT = /^(that|if|whether|because|as|["“‘'(])/i
const NOUN_CLAUSE_ROLES = ['subject', 'object', 'predicative']
// if keeps its own meaning after be ("The only reason I'd run is if a dog chased
// me"), after mind, and when it stands behind an "it" that nobody asks about
// ("It would be fun if …"). Elsewhere it asks whether.
const ASKS_WHETHER = /\b(matter|matters|mattered|remain|remains|remained|clear|unclear|certain|uncertain|sure|unsure|known|unknown|obvious|question|decided|seen)\b/i
function clauseLink(analysis, unit, words) {
  const text = words.toLowerCase()
  if (text !== 'if') return CLAUSE_LINKS[text]
  if (unit.role === 'predicative') return '表示「如果」'
  if (unit.role === 'object' && /^mind(s|ed)?$/i.test(analysis.tokens[firstToken(unit) - 1]?.text || '')) return '表示「要是」'
  if (unit.role === 'subject') {
    const said = [...sameLayer(analysis, unit, 'predicate'), ...sameLayer(analysis, unit, 'predicative')].map((item) => unitText(analysis, item)).join(' ')
    if (said && !ASKS_WHETHER.test(said)) return '表示「要是」'
  }
  return CLAUSE_LINKS[text]
}
const CLAUSE_LINKS = { that: '只起引导作用', whether: '表示「是否」', if: '表示「是否」' }

export function briefText(text) {
  const words = text.split(/\s+/)
  return words.length > 7 ? `${words.slice(0, 4).join(' ')} … ${words.slice(-2).join(' ')}` : text
}

// One line built only from recorded units and relations; a missing neighbour
// gives no line rather than a guess. The neighbour it names is returned too,
// so the sentence can light exactly the word the line talks about.
// The same-layer unit of a role closest to this one, preferring the given
// side. A layer may hold two flattened clauses ("A joined me, and we decided
// B"), so the first match in the layer can belong to the other clause.
function nearest(analysis, unit, role, prefer) {
  const at = Math.min(...unit.spans.map(span => span.start))
  const end = Math.max(...unit.spans.map(span => span.end))
  const candidates = sameLayer(analysis, unit, role)
  const before = candidates.filter(other => Math.max(...other.spans.map(span => span.end)) <= at)
    .sort((a, b) => Math.max(...b.spans.map(span => span.end)) - Math.max(...a.spans.map(span => span.end)))
  const after = candidates.filter(other => Math.min(...other.spans.map(span => span.start)) >= end).sort(byFirstToken)
  return (prefer === 'before' ? before[0] || after[0] : after[0] || before[0]) || candidates[0] || null
}

const PREPOSITION = /^(about|above|across|after|against|along|among|around|as|at|before|behind|below|beneath|beside|besides|between|beyond|by|despite|during|except|for|from|given|including|regarding|concerning|in|inside|into|like|near|of|off|on|onto|out|outside|over|past|since|through|throughout|to|toward|towards|under|until|unlike|up|upon|via|with|within|without)$/i

// "of how a city should be", "in what they assumed": the object belongs to the
// preposition in front of it, not to the nearest verb. A preposition recorded
// as part of the verb (look at) leaves the verb its object. The second of two
// joined objects takes the preposition of the first.
function governingPreposition(analysis, unit) {
  let at = firstToken(unit) - 1
  // "on both head and heart": both opens the pair, on governs it.
  while (at >= 0 && /^(["“‘'(]|both|either|neither)$/i.test(analysis.tokens[at].text)) at -= 1
  if (at < 0) return ''
  const word = analysis.tokens[at].text
  // "this rule as well as [what …]": the recorded coordinator is one word here, not the preposition as.
  const link = (index) => analysis.units.find((item) => item.connector === 'coordinator' && item.spans.length === 1 && item.spans[0].start <= index && index < item.spans[0].end)
  const coordinator = link(at)
  if (PREPOSITION.test(word) && !coordinator) {
    const inVerb = analysis.units.some((item) => ['predicate', 'nonfinite-verb'].includes(item.role)
      && item.spans.some((span) => span.start <= at && span.end > at)
      // "confident all along that …": along closes an adverbial of its own.
      || item.role === 'adverbial' && item.spans.at(-1).end === at + 1)
    if (inVerb) return ''
    // "due to the labour", "because of the rain": the two words work as one preposition.
    const before = analysis.tokens[at - 1]?.text || ''
    const paired = /^to$/i.test(word) ? /^(due|thanks|according|owing)$/i : /^of$/i.test(word) ? /^(because|instead|regardless|ahead)$/i : null
    // "ideas such as [using …]": such as is the pair the class learns, not as alone.
    return paired?.test(before) || /^as$/i.test(word) && /^such$/i.test(before) ? `${before.toLowerCase()} ${word.toLowerCase()}` : word.toLowerCase()
  }
  // Two joined nouns (success rather than downfall) keep the verb; a verb in -ing hangs on rather than.
  if (unit.form === 'gerund' && /^than$/i.test(word) && /^rather$/i.test(analysis.tokens[at - 1]?.text || '')) return 'rather than'
  let joined = false
  while (at >= 0 && (link(at) || !WORD.test(analysis.tokens[at].text) || /^(and|or|but|nor)$/i.test(analysis.tokens[at].text)
    // "moving, standing, or even lifting": even only colours the or before it.
    || /^(even|also|then|perhaps)$/i.test(analysis.tokens[at].text) && /^(and|or|but)$/i.test(analysis.tokens[at - 1]?.text || ''))) {
    // "of your illnesses, treatments, … and …": in a list the comma joins as and does.
    joined ||= WORD.test(analysis.tokens[at].text) || analysis.tokens[at].text === ','
    at -= 1
  }
  if (!joined) return ''
  // "explaining that “AI is one tool” and encouraging …": the first object may close with its quote mark.
  const previous = sameLayer(analysis, unit, unit.role).find((item) => {
    const end = Math.max(...item.spans.map((span) => span.end))
    return item.id !== unit.id && end > at && end <= firstToken(unit) && !analysis.tokens.slice(at + 1, end).some((token) => WORD.test(token.text))
  })
  return previous ? governingPreposition(analysis, previous) : ''
}

function relationLine(analysis, unit) {
  const units = indexUnits(analysis)
  const target = (kind) => {
    const relation = outgoing(analysis, unit, kind)
    return relation?.to.length === 1 ? units.get(relation.to[0]) : null
  }
  // Phrases open no layer: in "are formed by touching the lower lip", touching shares the
  // layer of are formed, yet the words that follow it inside the same phrase are its own.
  const phraseVerb = () => sameLayer(analysis, unit, 'nonfinite-verb')
    .filter((other) => firstToken(other) < firstToken(unit) && units.get(other.parentId)?.form === 'prepositional' && enclosesUnit(analysis, other.parentId, unit.id))
    .sort(byFirstToken).at(-1)
  // "put his phone down and started the car": his phone sits inside put … down.
  const splitVerb = () => ['predicate', 'nonfinite-verb'].flatMap((role) => sameLayer(analysis, unit, role))
    .find((other) => other.spans.length > 1 && other.spans[0].end <= firstToken(unit) && other.spans.at(-1).start > firstToken(unit)
      && !sameLayer(analysis, unit, 'subject').some((subject) => firstToken(subject) > other.spans[0].start && firstToken(subject) < firstToken(unit)))
  const verb = () => splitVerb() || phraseVerb() || nearest(analysis, unit, 'predicate', 'before') || nearest(analysis, unit, 'nonfinite-verb', 'before')
  const none = { text: '', targetId: null }
  if (unit.connector) return none
  // A clause or nonfinite phrase always says what it does in the sentence; for
  // plain words and phrases beside their partner the lit partner is enough.
  const structure = isLayerForm(unit.form)
  let partner = null
  let say = () => ''
  // Whether the words are worth saying; the partner lights up either way.
  let worth = () => structure || apart(analysis, unit, partner)
  if (unit.role === 'adverbial') {
    const named = target('modifies')
    partner = named || verb()
    // The title already carries the sense (时间状语); only an explicitly
    // recorded, non-adjacent target (PP attachment) adds anything.
    say = (words) => `修饰 ${words}`
    // while 讲成“而”，是拿两件事对照，不修饰前面那个动词。
    const contrast = /这里是“而”/.test(unit.noteZh || '')
    worth = () => Boolean(named) && !contrast && (structure || apart(analysis, unit, named))
  } else if (unit.role === 'attributive' || unit.role === 'appositive') {
    partner = target('modifies')
    if (partner && enclosesUnit(analysis, partner.id, unit.id)) partner = null
    say = (words) => `${unit.role === 'attributive' ? '修饰' : '说明'} ${words}`
    // An appositive is the explanation of its noun ("fears: heights, bears…"):
    // the named target is the content, so even one seated beside it says so.
    if (unit.role === 'appositive') worth = () => true
  } else if (['object', 'indirect-object', 'predicative'].includes(unit.role)) {
    // "about why spiders have …, centipedes …": each part belongs to what the whole group belongs to.
    const group = units.get(unit.parentId)
    const preposition = unit.role !== 'object' ? '' : governingPreposition(analysis, unit)
      || (unit.form === 'clause' && group?.form === 'coordination' && group.role === 'object' ? governingPreposition(analysis, group) : '')
    if (preposition) return { text: `${preposition} 的宾语`, targetId: null }
    if (unit.role === 'object' && /^worth$/i.test(analysis.tokens[firstToken(unit) - 1]?.text || '')) return { text: 'worth 的宾语', targetId: null }
    partner = verb()
    // "is confident that …": the clause fills out confident; is takes no object.
    const adjective = unit.role === 'object' && unit.form === 'clause' && partner ? sameLayer(analysis, unit, 'predicative')
      .find((other) => firstToken(other) > firstToken(partner) && firstToken(other) < firstToken(unit)) : null
    if (adjective) return { text: `接在 ${briefText(unitTrunkText(analysis, adjective))} 后面，说明具体内容`, targetId: adjective.id }
    say = (words) => `${words} 的${roleLabel(unit.role)}`
  } else if (unit.role === 'object-complement' || unit.role === 'subject-complement') {
    partner = target('complements')
    say = (words) => `补充说明 ${words}`
    // Which word a complement completes is the point of the explanation.
    worth = () => true
  } else if (unit.role === 'subject') {
    partner = nearest(analysis, unit, 'predicate', 'after')
    say = (words) => `${words} 的主语`
  } else if (unit.role === 'predicate') {
    partner = nearest(analysis, unit, 'subject', 'before')
    say = (words) => `主语是 ${words}`
  }
  if (!partner) {
    // A sentence appositive ("…, a choice that …") renames the whole clause
    // before it rather than one head noun, so no modifies target is recorded.
    return unit.role === 'appositive' ? { text: '说明前面的整句', targetId: null } : none
  }
  const words = briefText(verbWords(analysis, partner))
  const text = words && worth() ? say(words) : ''
  return { text: text && fitsLine(text) ? text : '', targetId: partner.id, apart: apart(analysis, unit, partner) }
}

// "it’s fine": ’s alone cannot be read, so the word it leans on is named with it.
function verbWords(analysis, unit) {
  const text = unitTrunkText(analysis, unit)
  const at = firstToken(unit)
  return unit.role === 'predicate' && /^['’](s|m|re|d|ll|ve)\b/i.test(text) && at > 0 && WORD.test(analysis.tokens[at - 1].text)
    ? `${analysis.tokens[at - 1].text}${text}` : text
}

const WORD = /[\p{L}\p{N}]/u

// True when at least one word stands between the two units, so the lit
// partner may not be where the eye already is.
function apart(analysis, unit, partner) {
  if (!partner) return false
  const own = coverage(analysis, unit.id)
  const other = coverage(analysis, partner.id)
  if (own.size === 0 || other.size === 0) return false
  const [a, b] = [[...own], [...other]].map(list => [Math.min(...list), Math.max(...list)])
  const [from, to] = a[1] < b[0] ? [a[1], b[0]] : b[1] < a[0] ? [b[1], a[0]] : [0, 0]
  for (let index = from + 1; index < to; index += 1) {
    if (WORD.test(analysis.tokens[index].text)) return true
  }
  return false
}

function bubbleRestore(analysis, restoreId) {
  const restore = restoreId ? analysis.restores.find((item) => item.id === restoreId) : null
  return restore ? { id: restore.id, label: RESTORE_BUTTON_LABELS[restore.kind], kindLabel: RESTORE_KIND_LABELS[restore.kind] } : null
}

export function difficultyBubble(analysis, difficulty) {
  return {
    title: difficulty.label,
    body: difficulty.rule,
    uncertain: focusView(analysis, difficulty.unitId).relations.some((relation) => relation.certainty === 'uncertain'),
    restore: bubbleRestore(analysis, difficulty.restoreId),
  }
}

// How a nonfinite structure's doer relates to its action, from the recorded
// voice: "逻辑主语是 medals，与「颁发」是被动关系". The doer is the logical
// subject, else the word an attributive modifies or a complement completes.
// The form is shown before this line, not inside it.
export function voiceLine(analysis, unitOrId) {
  const units = indexUnits(analysis)
  const unit = typeof unitOrId === 'string' ? units.get(unitOrId) : unitOrId
  if (!unit) return null
  const from = (kind) => analysis.relations.find(relation => relation.kind === kind && relation.from === unit.id
    && relation.certainty === 'certain' && relation.to.length === 1)
  // "her voice soft at first": the point another line refers to is no component of its own.
  if (unit.role === 'head') return null
  const relation = from('logical-subject')
    || (unit.role === 'attributive' ? from('modifies') : null)
    || (['object-complement', 'subject-complement'].includes(unit.role) ? from('complements') : null)
  const doer = relation ? units.get(relation.to[0]) : null
  if (!doer) return null
  // "time to practice", "a book to read": the noun in front of an active to do is seldom who does it; the draft names the doer or nothing is said.
  if (relation.kind === 'modifies' && unit.form === 'infinitive' && unit.voice !== 'passive') return null
  // Without a recorded voice the doer alone is news only for a structure whose
  // own line cannot name it: an attributive says 修饰 X, a complement 补充说明 X.
  if (!unit.voice && (relation.kind !== 'logical-subject' || ['attributive', 'object-complement', 'subject-complement'].includes(unit.role))) return null
  const words = briefText(unitTrunkText(analysis, doer))
  const action = unit.actionZh ? `「${unit.actionZh}」` : '动作'
  const subject = `逻辑主语是 ${words}`
  const options = {
    // 主动/被动关系 rather than 发出者/承受者: a path that leads somewhere does nothing.
    // Without a named action (or room for it) the plain 表示主动/被动 reads
    // better than a vague 与动作是…关系.
    active: [unit.actionZh ? `${subject}，与${action}是主动关系` : '', `${subject}，表示主动`],
    passive: [unit.actionZh ? `${subject}，与${action}是被动关系` : '', `${subject}，表示被动`],
    completed: [unit.actionZh ? `${subject}，表示已经${action}` : '', '表示完成，不是被动'],
  }[unit.voice] || [subject]
  const text = options.find(item => item && lineWidth(item) <= LIMITS.voiceLine)
  return text ? { text, targetId: doer.id } : null
}

// The neighbour a selection relates to, lit even when the bubble stays silent.
export function unitPartnerId(analysis, unitId) {
  const unit = indexUnits(analysis).get(unitId)
  if (!unit) return null
  return voiceLine(analysis, unit)?.targetId || relationLine(analysis, unit).targetId
}

export function unitBubble(analysis, unitId) {
  const unit = indexUnits(analysis).get(unitId)
  if (!unit) return null
  const own = analysis.restores.find((restore) => restore.unitId === unit.id)
    || (unit.form === 'clause' ? analysis.restores.find((restore) => analysis.units.some((child) => child.id === restore.unitId && child.parentId === unit.id && child.connector)) : null)
  const points = teachingPoints(analysis).filter(item => item.unitId === unitId && item.rule)
  const point = points.find(item => item.attention === 'priority') || points.find(item => item.attention === 'on-demand')
    // Its capsule is the only entry to this rule: 真正主语 has no second chip below the words.
    || points.find(item => ['postponed-subject', 'postponed-object'].includes(item.obstacle))
  let body = point ? point.rule : unitBody(analysis, unit)
  // The voice line names the same partner and says more, so it takes the
  // relation line's place.
  const line = voiceLine(analysis, unit) || relationLine(analysis, unit)
  // A clause says first what it does in the sentence, then what its connector
  // does inside it. Without room for both, the job wins only when its partner
  // sits apart; right beside it, the connector is the news.
  if (!point && unit.form === 'clause' && body && line.text && !unusualAntecedent(analysis, unit)) {
    const both = `${line.text}；${body}`
    // A note that already says 也是 change 的宾语 is not told so twice.
    const said = line.text.endsWith(`的${roleLabel(unit.role)}`) && body.includes(`的${roleLabel(unit.role)}`)
    body = said || (meaningfulUnitNote(unit) && !fitsLine(both)) ? body : fitsLine(both) ? both : line.apart ? line.text : body
  }
  const relation = body ? '' : line.text
  const uncertain = focusView(analysis, unitId).relations.some((relation) => relation.certainty === 'uncertain')
  if (!body && !relation && !own && !uncertain) return null
  return {
    title: unitDisplayLabel(analysis, unit) || unitTitleLabel(unit),
    body,
    relation,
    relationTargetId: line.targetId,
    uncertain,
    restore: bubbleRestore(analysis, own?.id || null),
  }
}

const CLOSING = /^[,.;:!?)\]”’%，。；：！？）]/u
const OPENING = /[(\[“‘（]$/u

// The sentence in reading order with one restore applied: kept words carry
// their token index (so underlines and arrows follow them), added words only text.
const SUBSTITUTES = new Set(['do', 'does', 'did', 'so', 'one', 'ones'])

function substitutesDropped(analysis, restore, scope) {
  if (restore.kind !== 'ellipsis') return []
  const kept = new Set()
  for (const segment of restore.segments) {
    if ('start' in segment) for (let index = segment.start; index < segment.end; index += 1) kept.add(index)
  }
  const dropped = []
  for (const span of scope.spans) {
    for (let index = span.start; index < span.end; index += 1) {
      if (!kept.has(index) && SUBSTITUTES.has(analysis.tokens[index].text.toLowerCase())) dropped.push(index)
    }
  }
  return dropped
}

// The bubble line once an ellipsis is filled in: what was added, and what it replaced.
export function restoreSummary(analysis, restoreId) {
  const restore = analysis.restores.find((item) => item.id === restoreId)
  const scope = restore ? indexUnits(analysis).get(restore.scopeId) : null
  if (!restore || !scope) return null
  if (restore.kind === 'antecedent') return `局部代入：${restoreText(analysis, restore)}`
  if (restore.kind !== 'ellipsis') return null
  const added = restore.segments.filter((segment) => 'text' in segment).map((segment) => segment.text)
  if (added.length === 0) return null
  const replaced = substitutesDropped(analysis, restore, scope).map((index) => analysis.tokens[index].text)
  const text = `补出 ${added.join('、')}`
  const full = replaced.length > 0 ? `${text}（替代 ${replaced.join('、')}）` : text
  if (fitsLine(full)) return full
  return fitsLine(text) ? text : null
}

export function restoreLayout(analysis, restoreId) {
  const { tokens } = analysis
  const restore = restoreId ? analysis.restores.find((item) => item.id === restoreId) : null
  const scope = restore ? indexUnits(analysis).get(restore.scopeId) : null
  const items = []
  const keep = (index, lowercase = false) => items.push({ kind: 'token', index, lowercase })
  if (!restore || !scope) {
    tokens.forEach((_, index) => keep(index))
  } else {
    const start = Math.min(...scope.spans.map((span) => span.start))
    const end = Math.max(...scope.spans.map((span) => span.end))
    for (let index = 0; index < start; index += 1) keep(index)
    for (const segment of restore.segments) {
      if ('text' in segment) {
        items.push({ kind: 'insert', text: segment.text })
        continue
      }
      for (let index = segment.start; index < segment.end; index += 1) keep(index, Boolean(segment.lowercase) && index === segment.start)
    }
    for (let index = end; index < tokens.length; index += 1) keep(index)
    // A substitute ("memristors do") stays in place, struck through, before the words it stood for.
    for (const index of substitutesDropped(analysis, restore, scope)) {
      const after = items.findIndex((item) => item.kind === 'token' && item.index === index - 1)
      const before = items.findIndex((item) => item.kind === 'token' && item.index === index + 1)
      const position = after >= 0 ? after + 1 : before
      if (position >= 0) items.splice(position, 0, { kind: 'token', index, lowercase: false, struck: true })
    }
  }
  return settleLayout(analysis, items)
}

// Spaces and the opening capital for a sentence whose words were moved, added
// or taken away.
export function settleLayout(analysis, items) {
  const { tokens } = analysis
  const text = analysis.source.sentenceText
  const shown = (item) => (item.kind === 'insert' ? item.text : tokens[item.index].text)
  const capital = /^[A-Z]/.test(tokens[0]?.text || '')
  return items.map((item, position) => {
    const previous = items[position - 1]
    let gap = ''
    if (previous) {
      if (item.kind === 'token' && previous.kind === 'token' && item.index === previous.index + 1) {
        gap = text.slice(tokens[previous.index].end, tokens[item.index].start)
      } else if (!CLOSING.test(shown(item)) && !OPENING.test(shown(previous))) {
        gap = ' '
      }
    }
    // A restore that starts the sentence starts it with a capital, like the original did.
    const capitalize = position === 0 && capital && !(item.kind === 'token' && item.index === 0)
    return { ...item, gap, capitalize }
  })
}

// Everything the card can show, as plain text: the sentence, the translation,
// every teaching rule and every restore, whether or not it has a standing badge.
export function copyText(analysis) {
  const lines = [analysis.source.sentenceText]
  if (analysis.translation) lines.push(analysis.translation.textZh)
  // Some rules are deliberately blank (passive is explained by the voice line);
  // a bare label would read as missing text once pasted into a handout.
  const rules = [...new Set(teachingPoints(analysis).filter((item) => item.rule).map((item) => `${item.label}：${item.rule}`))]
  if (rules.length > 0) lines.push('', ...rules)
  const capital = /^[A-Z]/.test(analysis.tokens[0]?.text || '')
  const restores = analysis.restores.map((restore) => {
    const scope = indexUnits(analysis).get(restore.scopeId)
    let text = restoreText(analysis, restore)
    if (capital && scope && Math.min(...scope.spans.map((span) => span.start)) === 0) text = text[0].toUpperCase() + text.slice(1)
    return `${RESTORE_KIND_LABELS[restore.kind]}：${text}`
  })
  if (restores.length > 0) lines.push('', ...restores)
  return lines.join('\n')
}
