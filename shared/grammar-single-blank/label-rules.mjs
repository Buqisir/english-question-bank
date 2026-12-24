// 语法填空考点标签里，单凭答案、提示词和空前文字就能断定的矛盾（BUB-663）。
// 导题写检索元数据时拦下重写（publicSearchMetadata.mjs 的 validateAuthoredPublicSearchMetadata），库里已有的由 label-check.mjs 列出来。
// 误拦会让导题卡住，所以宁可漏：答案自己说不清时态（情态动词、虚拟语气、缩写否定、空前已有助动词）就放过，
// 而且只在同一考点里另有一条路线说得通时才拦。要看语境的留在 label-check.mjs，只当疑点。
import { BARE_VERBS, finiteTense, progressiveAcrossBlank } from './fine.mjs'

const FINITE = {
  'present-stable-description': ['present'], 'present-frequency-marker': ['present'], 'present-progressive-current-action': ['present-progressive'],
  'past-explicit-time': ['past'], 'past-context-cue': ['past'], 'past-narrative-chain': ['past'], 'past-progressive-background': ['past-progressive'],
  'present-perfect-explicit-marker': ['present-perfect', 'present-perfect-progressive'], 'present-perfect-current-effect': ['present-perfect', 'present-perfect-progressive'],
  'past-perfect-prior-past': ['past-perfect', 'past-perfect-progressive'], 'modal-passive': ['modal'], 'future-explicit-marker': ['future'],
}
const RELATIVE = {
  'missing-subject': ['who', 'which', 'that', 'as'], 'missing-object-predicative': ['who', 'whom', 'which', 'that', 'as'],
  'missing-possessive': ['whose'], 'missing-adverbial': ['when', 'where', 'why', 'that'], 'preposition-relative': ['which', 'whom', 'whose', 'where'], 'as-special': ['as'],
}
const NOUN_CLAUSE = { 'that-clause': ['that'], 'whether-if': ['whether', 'if'], what: ['what', 'whatever'], who: ['who', 'whom', 'whose', 'whoever', 'whomever', 'which', 'whichever'],
  'when-where-why-how': ['when', 'where', 'why', 'how', 'however', 'whenever', 'wherever'] }
const COORDINATING = { 'addition-sequence': ['and', 'or', 'nor'], contrast: ['but', 'yet', 'while', 'however', 'whereas'], choice: ['or'], 'cause-effect': ['so', 'for', 'and'], 'not-but': ['but', 'not'],
  'not-just-but-also': ['but', 'just', 'also', 'not'], 'not-only-but-also': ['but', 'only', 'also', 'not'], 'both-and': ['and', 'both'], 'either-or': ['or', 'either'], 'neither-nor': ['nor', 'neither'], 'whether-or': ['or', 'whether'] }
const CLOSED = { 'relative-clause': RELATIVE, 'noun-clause': NOUN_CLAUSE, coordinating: COORDINATING }

const AUXILIARY = /\b(?:am|is|are|was|were|be|been|being|has|have|had|do|does|did|can|could|may|might|must|should|would|will|shall|cannot|to|need|dare|ought|let|make|makes|made|help|helps|helped)\b|n't|n’t|'(?:s|re|ve|d|ll)\b|’(?:s|re|ve|d|ll)\b/i

const MODAL = /\b(?:can|could|may|might|must|should|would|will|shall|cannot|to|need|dare|ought)\b|n't|n’t/i

/** 答案单独就能说清的时态；说不清是 null。 */
function clearTense(answer, hint, route, before) {
  const parts = answer.trim().toLowerCase().split(/\s+/)
  if (parts.length > 1) {
    // had to walk、did not know、助动词倒装等交给人；只认 be / have / will 打头的完整谓语。
    if (!/^(?:am|is|are|was|were|has|have|had|will|shall)$/.test(parts[0]) || parts[1] === 'to') return null
    // be going to、be always doing 按意思归路线；空前有情态动词时 have done 只是它的后半截。
    if (parts[1] === 'going' && parts[2] === 'to' || parts.some(part => ['always', 'constantly', 'forever', 'continually'].includes(part)) || parts[0] === 'have' && /\b(?:can|could|may|might|must|should|would|will|shall|cannot)\b|n't|n’t|['’]ll\b/i.test(before)) return null
    return finiteTense(answer, hint, route)
  }
  // 单个词：空前有助动词时可能是分词或原形（has already ____、can be collected and ____）。
  if (AUXILIARY.test(before)) return null
  const base = String(hint ?? '').trim().toLowerCase()
  if (['am', 'is', 'are', 'was', 'were', 'has'].includes(parts[0]) || /(?:ed|[^s]s)$/.test(parts[0]) && parts[0] !== base && !BARE_VERBS.has(parts[0])) return finiteTense(answer, hint, route)
  return null
}

/**
 * @param {{facetKey: string|null, route: string|null, features?: string[], hint?: string|null, answers: string[], voice?: string|null, before: string, after?: string|null}} item
 *   answers 是全部并列答案，有一个对得上或说不清就不算矛盾；before 是空所在句里空前的文字，after 是空后的文字
 * @returns {Array<{code: string, message: string}>}
 */
export function certainLabelIssues({ facetKey, route, features = [], hint = null, answers, voice = null, before, after = null }) {
  const short = String(facetKey ?? '').replace(/^grammar-fill\./, '')
  const forms = answers.map(form => form.toLowerCase())
  if (!route || !forms.length) return []
  // 名词变动词作谓语的，时态路线写在 feature 里。
  const finiteRoute = short === 'given.verb.finite' ? route : short === 'given.conversion.noun-to-verb' && route === 'finite-result' ? features[0] : null
  if (FINITE[finiteRoute]) {
    const tenses = answers.map(form => clearTense(form, hint, finiteRoute, before))
    const fits = tense => FINITE[finiteRoute].includes(tense) || finiteRoute === 'modal-passive' && tense === 'future' && voice === 'passive'
    return tenses.includes(null) || tenses.some(fits) || answers.some(form => FINITE[finiteRoute].includes(progressiveAcrossBlank(form, after))) ? [] : [{ code: 'tense-route', message: `路线 ${finiteRoute}，答案时态是 ${tenses[0]}` }]
  }
  if (short === 'no-hint.article') {
    const [the, indefinite] = [forms.includes('the'), forms.some(form => form === 'a' || form === 'an')]
    return route.startsWith('the-') && indefinite && !the || route.startsWith('indefinite') && the && !indefinite
      ? [{ code: 'article-route', message: `路线 ${route}，答案是 ${forms[0]}` }] : []
  }
  const table = CLOSED[short.replace('no-hint.conjunction.', '')]
  const fits = words => forms.some(form => words.includes(form))
  return table?.[route] && !fits(table[route]) && Object.values(table).some(fits) ? [{ code: 'word-route', message: `路线 ${route}，答案是 ${forms[0]}` }] : []
}

/** 拿不准、只当疑点列给人看的同类问题；certainLabelIssues 已经列出的不重复。 */
export function doubtfulLabelIssues(item) {
  const { facetKey, route, hint = null, answers, voice = null, before, after = null } = item
  const short = String(facetKey ?? '').replace(/^grammar-fill\./, '')
  const answer = answers[0]?.toLowerCase() ?? ''
  const issues = []
  const certain = new Set(certainLabelIssues(item).map(({ code }) => code))
  const add = (code, message) => { if (!certain.has(code)) issues.push({ code, message }) }
  if (short === 'given.verb.finite') {
    const tenses = answers.map(form => finiteTense(form, hint, route))
    if (!tenses[0]) add('finite-form', `标成谓语，答案 ${answer} 看不出时态`)
    else if (FINITE[route] && !tenses.some(tense => FINITE[route].includes(tense)) && !answers.some(form => FINITE[route].includes(progressiveAcrossBlank(form, after)))) add('tense-route', `路线 ${route}，答案时态像是 ${tenses[0]}`)
    if (route === 'modal-passive' && voice !== 'passive') add('modal-passive-voice', `标成情态动词后用被动，答案 ${answer} 不是被动`)
    if (route === 'modal-passive' && !MODAL.test(`${before} ${answer}`)) add('modal-missing', '标成情态动词后用被动，空前没有情态动词')
  }
  if (short === 'no-hint.article' && !['a', 'an', 'the'].includes(answer)) add('article-answer', `冠词题答案是 ${answer}`)
  const allowed = CLOSED[short.replace('no-hint.conjunction.', '')]?.[route]
  if (allowed && !answers.some(form => allowed.includes(form.toLowerCase()))) add('word-route', `路线 ${route}，答案是 ${answer}`)
  return issues
}
