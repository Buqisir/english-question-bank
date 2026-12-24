// 语法填空考点标签里，单凭答案、提示词和空前文字就能断定的矛盾（BUB-663）。
// 导题写检索元数据时拦下重写（publicSearchMetadata.mjs 的 validateAuthoredPublicSearchMetadata），库里已有的由 label-check.mjs 列出来。
// 只放程序说了就算的规则；要看语境的（前后置、限制性、非谓语形式）留在 label-check.mjs，只当疑点。
import { finiteTense } from './fine.mjs'

const FINITE = {
  'present-stable-description': ['present'], 'present-frequency-marker': ['present'], 'present-progressive-current-action': ['present-progressive'],
  'past-explicit-time': ['past'], 'past-context-cue': ['past'], 'past-narrative-chain': ['past'], 'past-progressive-background': ['past-progressive'],
  'present-perfect-explicit-marker': ['present-perfect', 'present-perfect-progressive'], 'present-perfect-current-effect': ['present-perfect', 'present-perfect-progressive'],
  'past-perfect-prior-past': ['past-perfect', 'past-perfect-progressive'], 'modal-passive': ['modal'], 'future-explicit-marker': ['future'],
}
const RELATIVE = {
  'missing-subject': ['who', 'which', 'that', 'as'], 'missing-object-predicative': ['who', 'whom', 'which', 'that', 'as'],
  'missing-possessive': ['whose'], 'missing-adverbial': ['when', 'where', 'why'], 'preposition-relative': ['which', 'whom', 'whose'], 'as-special': ['as'],
}
const NOUN_CLAUSE = { 'that-clause': ['that'], 'whether-if': ['whether', 'if'], what: ['what', 'whatever'], who: ['who', 'whom', 'whose', 'whoever', 'whomever', 'which', 'whichever'],
  'when-where-why-how': ['when', 'where', 'why', 'how', 'however', 'whenever', 'wherever'] }
const COORDINATING = { 'addition-sequence': ['and', 'or', 'nor'], contrast: ['but', 'yet', 'while', 'however'], choice: ['or'], 'cause-effect': ['so', 'for', 'and'], 'not-but': ['but'],
  'not-just-but-also': ['but', 'just'], 'not-only-but-also': ['but', 'only'], 'both-and': ['and', 'both'], 'either-or': ['or', 'either'], 'neither-nor': ['nor', 'neither'], 'whether-or': ['or', 'whether'] }
const CLOSED = { 'relative-clause': RELATIVE, 'noun-clause': NOUN_CLAUSE, coordinating: COORDINATING }

const MODAL = /\b(?:can|could|may|might|must|should|would|will|shall|cannot|to|need|dare|ought)\b|n't|n’t/i

/**
 * @param {{facetKey: string|null, route: string|null, features?: string[], hint?: string|null, answers: string[], voice?: string|null, before: string}} item
 *   answers 是全部并列答案，有一个对得上就不算矛盾；before 是空所在句里空前的文字
 * @returns {Array<{code: string, message: string}>}
 */
export function certainLabelIssues({ facetKey, route, features = [], hint = null, answers, voice = null, before }) {
  const issues = []
  const add = (code, message) => issues.push({ code, message })
  const short = String(facetKey ?? '').replace(/^grammar-fill\./, '')
  const forms = answers.map(form => form.toLowerCase())
  const answer = forms[0] ?? ''
  // 名词变动词作谓语的，时态路线写在 feature 里。
  const finiteRoute = short === 'given.verb.finite' ? route : short === 'given.conversion.noun-to-verb' && route === 'finite-result' ? features[0] : null
  if (finiteRoute) {
    const tenses = answers.map(form => finiteTense(form, hint, finiteRoute))
    // 名词变动词的单个词（breathe、feed）不以 -ed 结尾时，程序分不出是原形还是不规则过去式，不下结论。
    const unsure = route === 'finite-result' && forms.some((form, index) => tenses[index] === 'past' && /^[^\s]+$/.test(form) && !form.endsWith('ed'))
    if (!tenses[0]) add('finite-form', `标成谓语，答案 ${answer} 看不出时态`)
    else if (!unsure && FINITE[finiteRoute] && !tenses.some(value => FINITE[finiteRoute].includes(value))) add('tense-route', `路线 ${finiteRoute}，答案时态是 ${tenses[0]}`)
    if (finiteRoute === 'modal-passive' && voice !== 'passive') add('modal-passive-voice', `标成情态动词后用被动，答案 ${answer} 不是被动`)
    if (finiteRoute === 'modal-passive' && !MODAL.test(`${before} ${answer}`)) add('modal-missing', '标成情态动词后用被动，空前没有情态动词')
  }
  if (short === 'no-hint.article') {
    if (!['a', 'an', 'the'].includes(answer)) add('article-answer', `冠词题答案是 ${answer}`)
    else if (route?.startsWith('the-') !== forms.includes('the') && !(route?.startsWith('indefinite') && forms.some(form => form !== 'the'))) add('article-route', `路线 ${route}，答案是 ${answer}`)
  }
  const allowed = CLOSED[short.replace('no-hint.conjunction.', '')]?.[route]
  if (allowed && !forms.some(form => allowed.includes(form))) add('word-route', `路线 ${route}，答案是 ${answer}`)
  return issues
}
