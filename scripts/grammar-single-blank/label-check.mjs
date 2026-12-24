// 语法单空题标签自查（BUB-663）：用答案、提示词和题面找自相矛盾的考点、路线、特征标签。只列出来，不改数据。
// 有疑点的交两个模型重判（文件末尾的命令），不一致的列给人看。
import { fineGrammarCategory, finiteTense, participlePosition, relativeRestriction } from '../../shared/grammar-single-blank/fine.mjs'

const FINITE = {
  'present-stable-description': ['present'], 'present-frequency-marker': ['present'], 'present-progressive-current-action': ['present-progressive'],
  'past-explicit-time': ['past'], 'past-context-cue': ['past'], 'past-narrative-chain': ['past'], 'past-progressive-background': ['past-progressive'],
  'present-perfect-explicit-marker': ['present-perfect', 'present-perfect-progressive'], 'present-perfect-current-effect': ['present-perfect', 'present-perfect-progressive'],
  'past-perfect-prior-past': ['past-perfect', 'past-perfect-progressive'], 'modal-passive': ['modal'],
}
const NON_FINITE = [
  [/^(?:adverbial-(?:purpose|adjective-complement|unexpected-result)|attributive-(?:future|abstract-content|special-limiter)|object-verb-to-infinitive|object-wh-infinitive|subject-infinitive|subject-passive-infinitive|predicative-nominal-(?:passive-)?infinitive)$/, ['to-do', 'to-be-done', 'to-have-done']],
  [/^(?:adverbial-active|appositive-gerund|object-verb-gerund|object-preposition|subject-direct-gerund|subject-fixed-gerund-frame|predicative-nominal-gerund|predicative-participle-property)$/, ['doing', 'being-done', 'having-done']],
  [/^(?:subject-direct-passive-gerund|predicative-nominal-passive-gerund)$/, ['being-done']],
  [/^adverbial-prior-active$/, ['having-done']],
  [/^(?:adverbial-passive|predicative-participle-state|object-complement-participle-state)$/, ['done', 'being-done']],
  [/^attributive-participle$/, ['doing', 'done', 'being-done']],
]
const RELATIVE = {
  'missing-subject': ['who', 'which', 'that', 'as'], 'missing-object-predicative': ['who', 'whom', 'which', 'that', 'as'],
  'missing-possessive': ['whose'], 'missing-adverbial': ['when', 'where', 'why'], 'preposition-relative': ['which', 'whom', 'whose'], 'as-special': ['as'],
}
const NOUN_CLAUSE = { 'that-clause': ['that'], 'whether-if': ['whether', 'if'], what: ['what', 'whatever'], who: ['who', 'whom', 'whose', 'whoever', 'whomever', 'which', 'whichever'],
  'when-where-why-how': ['when', 'where', 'why', 'how', 'however', 'whenever', 'wherever'] }
const COORDINATING = { 'addition-sequence': ['and', 'or', 'nor'], contrast: ['but', 'yet', 'while'], choice: ['or'], 'cause-effect': ['so', 'for', 'and'], 'not-but': ['but'],
  'not-just-but-also': ['but', 'just'], 'not-only-but-also': ['but', 'only'], 'both-and': ['and', 'both'], 'either-or': ['or', 'either'], 'neither-nor': ['nor', 'neither'], 'whether-or': ['or', 'whether'] }
const CLOSED = { 'relative-clause': RELATIVE, 'noun-clause': NOUN_CLAUSE, coordinating: COORDINATING }

// 不规则变化（be → was、go → went、good → well、one → first）前两个字母对不上是正常的。
const SUPPLETIVE = new Set(['be', 'go', 'good', 'well', 'bad', 'one', 'two', 'i', 'we', 'he', 'she', 'they', 'it', 'you', 'eat', 'buy', 'bring', 'think', 'seek', 'teach', 'catch', 'fight', 'have', 'many', 'much', 'little', 'live', 'sleep', 'person', 'man', 'woman'])

/**
 * @param {object} item  切出来的题（cut.mjs 的形状，加 answers）
 * @param {{facetKey?: string|null, route?: string|null}|null} [other]  另一份标签（检索元数据），和讲评不一致也列出来
 * @returns {Array<{code: string, message: string}>}
 */
export function labelIssues(item, other = null) {
  const issues = []
  const add = (code, message) => issues.push({ code, message })
  const short = String(item.facetKey ?? '').replace(/^grammar-fill\./, '')
  const { route, stem } = item
  const hint = stem.hint
  const answer = String(item.answers[0] ?? '').toLowerCase()
  const forms = item.answers.map(form => form.toLowerCase())

  if (short.startsWith('given.') && !hint) add('hint-missing', '标成有提示词，题面没有提示词')
  if (short.startsWith('no-hint.') && hint) add('hint-unexpected', `标成无提示词，题面有提示词 ${hint}`)
  if (hint && !SUPPLETIVE.has(hint.toLowerCase())) {
    const base = hint.toLowerCase().replace(/^be\s+/, '')
    const related = forms.some(form => form.split(/\s+/).some(word => word.replace(/^(?:un|in|im|il|ir|dis|non-?|re)(?=.{3})/, '').slice(0, 1) === base[0] || word[0] === base[0]))
    if (!related) add('answer-unrelated', `答案 ${answer} 不像 ${hint} 的变化形式`)
  }
  if (short === 'given.verb.finite') {
    const tense = finiteTense(answer, hint, route)
    const tenses = item.answers.map(form => finiteTense(form, hint, route))
    if (!tense) add('finite-form', `标成谓语，答案 ${answer} 看不出时态`)
    else if (FINITE[route] && !tenses.some(value => FINITE[route].includes(value))) add('tense-route', `路线 ${route}，答案时态是 ${tense}`)
    if (route === 'modal-passive' && item.voice !== 'passive') add('modal-passive-voice', `标成情态动词后用被动，答案 ${answer} 不是被动`)
    if (route === 'modal-passive' && !/\b(?:can|could|may|might|must|should|would|will|shall|cannot|to|need|dare|ought)\b|n't|n’t/i.test(`${stem.before} ${answer}`)) add('modal-missing', '标成情态动词后用被动，空前没有情态动词')
  }
  if (short === 'given.verb.non-finite') {
    const [, allowed] = NON_FINITE.find(([pattern]) => pattern.test(route)) ?? []
    if (!item.form) add('non-finite-form', `答案 ${answer} 看不出非谓语形式`)
    else if (allowed && !allowed.includes(item.form)) add('form-route', `路线 ${route}，答案形式是 ${item.form}`)
    if (route === 'attributive-participle') {
      const labelled = participlePosition(item.features, null)
      const seen = participlePosition([], stem)
      if (!labelled) add('position-missing', seen ? `缺前后置标签，程序看是${seen === 'pre' ? '前置' : '后置'}` : '缺前后置标签，程序也定不了')
      else if (seen && seen !== labelled) add('position-mismatch', `标签是${labelled === 'pre' ? '前置' : '后置'}，题面看是${seen === 'pre' ? '前置' : '后置'}`)
    }
  }
  if (short === 'no-hint.article') {
    if (!['a', 'an', 'the'].includes(answer)) add('article-answer', `冠词题答案是 ${answer}`)
    else if (route?.startsWith('the-') !== forms.includes('the') && !(route?.startsWith('indefinite') && forms.some(form => form !== 'the'))) add('article-route', `路线 ${route}，答案是 ${answer}`)
  }
  if (short === 'no-hint.conjunction.relative-clause') {
    const labelled = relativeRestriction(item.features, route, null)
    const seen = relativeRestriction([], route, stem)
    if (!labelled) add('restriction-missing', `缺限制性标签，程序看是${seen === 'restrictive' ? '限制性' : '非限制性'}`)
    else if (labelled !== seen) add('restriction-mismatch', `标签是${labelled === 'restrictive' ? '限制性' : '非限制性'}，空前${seen === 'restrictive' ? '没有' : '有'}逗号`)
  }
  const table = CLOSED[short.replace('no-hint.conjunction.', '')]
  if (table?.[route] && !forms.some(form => table[route].includes(form))) add('word-route', `路线 ${route}，答案是 ${answer}`)
  if (short === 'given.conversion.adjective-to-adverb' && !/ly$/.test(answer) && !['well', 'fast', 'hard', 'high', 'deep', 'late', 'long', 'straight', 'forward'].includes(answer)) add('adverb-form', `变副词，答案是 ${answer}`)
  if (short === 'given.noun.number' && !/s$/.test(answer) && ['quantity-determiner', 'contextual-multiple-generic'].includes(route) && answer === hint?.toLowerCase()) add('number-form', '标成复数，答案和提示词一样')
  if (/^given\.conversion\..+-to-(?:noun|adjective)$/.test(short) && !fineGrammarCategory({ ...item, hint })) add('derivation-unknown', `${hint} → ${answer} 不是派生（只差单复数）或后缀不在表里`)
  if (other?.facetKey && other.facetKey !== item.facetKey) add('labels-disagree-facet', `讲评标 ${short}，检索元数据标 ${other.facetKey.replace(/^grammar-fill\./, '')}`)
  else if (other?.route && other.route !== route) add('labels-disagree-route', `讲评标 ${route}，检索元数据标 ${other.route}`)
  return issues
}

// 限制性标签没写时程序看逗号就能定，前后置由 qc.mjs label 补，都不算疑点。
const HANDLED = new Set(['restriction-missing', 'position-missing'])

//   label-check.mjs --assets <paper-assets 目录> --out <目录>
// 写 issues.json（每道题的疑点和现有标签，给人看）、tasks.jsonl（给两个模型重判，不带现有标签）、routes.json（可选的考点和路线）。
// 重判提示词 prompts/grammar-single-blank-relabel-v1.md。
//   label-check.mjs --issues issues.json --first a.jsonl --second b.jsonl --out report.md
// 两个模型一致的给出建议，不一致的留给人看。
async function main() {
  const { mkdirSync, readFileSync, writeFileSync, existsSync } = await import('node:fs')
  const path = await import('node:path')
  const { grammarFacetLabel, grammarRouteLabel, grammarRoutesOf, GRAMMAR_FACETS } = await import('../../shared/grammar-single-blank/labels.mjs')
  const option = name => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : null }
  const out = option('--out')
  if (option('--issues')) {
    const read = file => new Map(readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).map(line => [line.id, `${line.facetKey}|${line.route}`]))
    const [first, second] = [read(option('--first')), read(option('--second'))]
    const name = key => { const [facet, route] = key.split('|'); return `${grammarFacetLabel(facet)} · ${grammarRouteLabel(facet, route)}` }
    const groups = { keep: [], change: [], differ: [] }
    for (const item of JSON.parse(readFileSync(option('--issues'), 'utf8'))) {
      const [a, b] = [first.get(item.id), second.get(item.id)]
      if (!a || !b) continue
      const now = `${item.facetKey}|${item.route}`
      const line = `- ${item.paperId} 第 ${item.blankNo} 题：${item.text}\n  - 疑点：${item.issues.map(issue => issue.message).join('；')}\n  - 现在：${name(now)}${a === b ? (a === now ? '' : `\n  - 建议：${name(a)}`) : `\n  - 甲：${name(a)}\n  - 乙：${name(b)}`}`
      groups[a !== b ? 'differ' : a === now ? 'keep' : 'change'].push(line)
    }
    writeFileSync(out, `# 考点标签重判\n\n## 两个模型都判要改（${groups.change.length}）\n\n${groups.change.join('\n')}\n\n## 两个模型不一致，请人看（${groups.differ.length}）\n\n${groups.differ.join('\n')}\n\n## 两个模型都判现有标签对（${groups.keep.length}）\n\n${groups.keep.join('\n')}\n`)
    console.log(JSON.stringify(Object.fromEntries(Object.entries(groups).map(([key, list]) => [key, list.length]))))
    return
  }
  const { createGrammarSingleBlankStore } = await import('../../server/grammar-single-blank/store.mjs')
  const assets = path.resolve(option('--assets'))
  mkdirSync(out, { recursive: true })
  const store = createGrammarSingleBlankStore({ paperAssetsDir: assets, rootDir: path.join(out, 'no-qc') })
  const metadata = new Map()
  const otherOf = item => {
    if (!metadata.has(item.paperId)) {
      const file = path.join(assets, item.paperId, 'latest/public-search-metadata-v1.json')
      metadata.set(item.paperId, new Map((existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).groups : []).filter(group => group.family === 'grammar-fill')
        .flatMap(group => group.metadata?.questions ?? []).map(question => [question.questionId, { facetKey: question.facetKey, route: question.similarityProfile?.route }])))
    }
    return metadata.get(item.paperId).get(item.questionId)
  }
  const stages = new Map(store.qcQueue({ onlyPending: false, limit: 100000 }).items.map(entry => [entry.fingerprint, entry.stages]))
  const found = []
  for (const [item] of store.getSnapshot().items.values()) {
    const issues = labelIssues(item, otherOf(item)).filter(issue => !HANDLED.has(issue.code))
    if (!issues.length) continue
    const { before, hint, after } = stages.get(item.fingerprint)?.at(-1)?.stem ?? item.stem // 重判看得到上文
    found.push({ id: item.fingerprint, paperId: item.paperId, blankNo: item.blankNo, facetKey: item.facetKey, route: item.route, issues,
      text: `${before}【${item.answers[0]}】${hint ? ` (${hint})` : ''}${after}` })
  }
  writeFileSync(path.join(out, 'issues.json'), `${JSON.stringify(found, null, 1)}\n`)
  writeFileSync(path.join(out, 'tasks.jsonl'), found.map(({ id, text }) => `${JSON.stringify({ id, text })}\n`).join(''))
  writeFileSync(path.join(out, 'routes.json'), `${JSON.stringify(GRAMMAR_FACETS.map(({ facetKey, label }) => ({ facetKey, label, routes: Object.fromEntries(grammarRoutesOf(facetKey).map(route => [route, grammarRouteLabel(facetKey, route)])) })), null, 1)}\n`)
  const byCode = found.flatMap(item => item.issues).reduce((all, { code }) => ({ ...all, [code]: (all[code] ?? 0) + 1 }), {})
  console.log(JSON.stringify({ items: found.length, byCode }))
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
