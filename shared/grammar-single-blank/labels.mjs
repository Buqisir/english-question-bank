// 语法单空题库的考点、判断路线中文叫法（入口一「语法考点」视图、练习纸块标题、讲评栏「同考点的空」共用）。
// 考点叫法沿用整卷页讲评的 24 类（app/src/features/paper-intelligence/grammarFillFacetRegistry.ts），
// 路线是导题讲评 similarityProfile.route 的受控值（server/paper-import-ai/grammar-fill-similarity-v1.json）。
// 路线叫法由线程 B 出初稿（2026-12-10），规划线程核对；对不上表的路线照原样显示英文键，不猜。

/** 第一层分组：有提示词 / 无提示词。 */
export const GRAMMAR_FACET_GROUPS = [
  { key: 'given', label: '有提示词' },
  { key: 'no-hint', label: '无提示词' },
]

/** 考点：显示顺序就是这个顺序。 */
export const GRAMMAR_FACETS = [
  ['grammar-fill.given.verb.finite', '谓语动词'],
  ['grammar-fill.given.verb.non-finite', '非谓语动词'],
  ['grammar-fill.given.noun.number', '名词的数'],
  ['grammar-fill.given.noun.genitive', '名词的格'],
  ['grammar-fill.given.adjective.comparison', '形容词比较等级'],
  ['grammar-fill.given.conversion.noun-to-noun', '词形转换（名词→名词）'],
  ['grammar-fill.given.conversion.noun-to-adjective', '词形转换（名词→形容词）'],
  ['grammar-fill.given.conversion.noun-to-verb', '词形转换（名词→动词）'],
  ['grammar-fill.given.conversion.adjective-to-adverb', '词形转换（形容词→副词）'],
  ['grammar-fill.given.conversion.adjective-to-noun', '词形转换（形容词→名词）'],
  ['grammar-fill.given.conversion.adjective-to-adjective', '词形转换（形容词→形容词）'],
  ['grammar-fill.given.conversion.verb-to-adjective', '词形转换（动词→形容词）'],
  ['grammar-fill.given.conversion.verb-to-noun', '词形转换（动词→名词）'],
  ['grammar-fill.given.conversion.verb-to-adverb', '词形转换（动词→副词）'],
  ['grammar-fill.given.pronoun', '代词（给定）'],
  ['grammar-fill.given.numeral', '数词'],
  ['grammar-fill.no-hint.preposition', '介词'],
  ['grammar-fill.no-hint.article', '冠词'],
  ['grammar-fill.no-hint.pronoun', '代词（无提示词）'],
  ['grammar-fill.no-hint.conjunction.coordinating', '并列连词'],
  ['grammar-fill.no-hint.conjunction.relative-clause', '定语从句'],
  ['grammar-fill.no-hint.conjunction.noun-clause', '名词性从句'],
  ['grammar-fill.no-hint.conjunction.adverbial-clause', '状语从句'],
  ['grammar-fill.no-hint.conjunction.cleft', '强调句'],
].map(([facetKey, label]) => ({ facetKey, label, group: facetKey.startsWith('grammar-fill.given.') ? 'given' : 'no-hint' }))

/** 判断路线：按考点分，键是「考点|路线」（同名路线在不同考点意思不同，如 derived-noun）。 */
const ROUTES = {
  'grammar-fill.given.verb.finite': {
    'present-stable-description': '说常理、现状，用一般现在时',
    'present-frequency-marker': '有 often、every day，用一般现在时',
    'present-progressive-current-action': '此刻正在做，用现在进行时',
    'past-explicit-time': '句里有过去时间，用过去时',
    'past-context-cue': '时间在前文，用过去时',
    'past-narrative-chain': '前后都在讲过去的事，用过去时',
    'present-perfect-explicit-marker': '有 since、so far，用现在完成时',
    'present-perfect-current-effect': '过去的事影响到现在，用现在完成时',
    'past-progressive-background': '过去某时正在做，用过去进行时',
    'past-perfect-prior-past': '发生在过去的过去，用过去完成时',
    'modal-passive': '情态动词后要用被动',
    'future-explicit-marker': '有 in the future、next 一类，用一般将来时',
  },
  'grammar-fill.given.verb.non-finite': {
    'adverbial-purpose': '作目的状语，用 to do',
    'adverbial-adjective-complement': '作状语，形容词后用 to do',
    'adverbial-unexpected-result': '意外的结果，用 only to do',
    'adverbial-active': '作状语，主动用 doing',
    'adverbial-passive': '作状语，被动用 done',
    'adverbial-prior-active': '先于谓语发生，用 having done',
    'attributive-future': '作定语，还没发生用 to do',
    'attributive-abstract-content': '作定语，说明抽象名词的内容，用 to do',
    'attributive-special-limiter': '作定语，前有序数词或最高级，用 to do',
    'attributive-participle': '作定语，用分词',
    'appositive-gerund': '作同位语，用 doing',
    'object-verb-to-infinitive': '动词后接 to do',
    'object-verb-gerund': '动词后接 doing',
    'object-form-changes-meaning': '作宾语，to do 和 doing 意思不同，看语境',
    'object-wh-infinitive': '作宾语，疑问词后用 to do',
    'object-preposition': '介词后接 doing',
    'object-but-structure': '作宾语，but 前有 do 用 do，没有用 to do',
    'subject-direct-gerund': '作主语，用 doing',
    'subject-direct-passive-gerund': '作主语，被动用 being done',
    'subject-infinitive': '作主语，用 to do',
    'subject-passive-infinitive': '作主语，被动用 to be done',
    'subject-fixed-gerund-frame': '作主语，固定句型里用 doing',
    'predicative-nominal-gerund': '作表语，说内容用 doing',
    'predicative-nominal-passive-gerund': '作表语，被动用 being done',
    'predicative-nominal-infinitive': '作表语，说内容或目的用 to do',
    'predicative-nominal-passive-infinitive': '作表语，被动用 to be done',
    'predicative-participle-property': '作表语，说事物的性质用 doing',
    'predicative-participle-state': '作表语，说人的感受或状态用 done',
    'object-complement-general': '作宾补，一般动词后用 to do',
    'object-complement-sensory': '作宾补，感官动词后用 do 或 doing',
    'object-complement-special': '作宾补，使役动词后用 do',
    'object-complement-with': '作宾补，with 复合结构看宾语主动被动',
    'object-complement-participle-state': '作宾补，宾语被动或处于某状态用 done',
    'subject-complement-linking': '作主补，系动词后看主语主动被动',
    'subject-complement-general-passive': '作主补，一般动词的被动后用 to do',
    'subject-complement-reporting-passive': '作主补，be said 一类后用 to do',
    'subject-complement-sensory-passive': '作主补，感官动词的被动后用 to do 或 doing',
    'subject-complement-special-passive': '作主补，使役动词的被动后用 to do',
  },
  'grammar-fill.given.conversion.noun-to-noun': { 'derived-noun': '派生名词' },
  'grammar-fill.given.conversion.noun-to-adjective': { 'derived-adjective': '派生形容词' },
  'grammar-fill.given.conversion.noun-to-verb': { 'finite-result': '变动词后作谓语', 'non-finite-result': '变动词后作非谓语' },
  'grammar-fill.given.conversion.adjective-to-adverb': {
    'modify-adjective': '修饰形容词',
    'modify-predicate': '修饰谓语动词',
    'modify-non-finite': '修饰非谓语',
    'modify-sentence': '修饰整句',
    'modify-adverb-number-quantity': '修饰副词或数量',
  },
  'grammar-fill.given.conversion.adjective-to-noun': { 'derived-noun': '派生名词' },
  'grammar-fill.given.conversion.adjective-to-adjective': { 'negative-prefix': '加否定前缀', 'suffix-derivation': '加后缀派生' },
  'grammar-fill.given.conversion.verb-to-adjective': { 'true-derived-adjective': '派生形容词' },
  'grammar-fill.given.conversion.verb-to-noun': { 'derived-noun': '派生名词' },
  'grammar-fill.given.conversion.verb-to-adverb': { 'derived-adverb': '派生副词' },
  'grammar-fill.given.noun.number': {
    'quantity-determiner': '数量词提示复数',
    'sentence-number-agreement': '句中一致关系',
    'parallel-structure': '并列结构',
    'contextual-multiple-generic': '语境里泛指多个',
    'countable-sense-shift': '可数时意思变了',
  },
  'grammar-fill.given.noun.genitive': { genitive: '所有格' },
  'grammar-fill.given.adjective.comparison': { comparative: '比较级', superlative: '最高级' },
  'grammar-fill.given.pronoun': {
    'object-pronoun': '宾格',
    'possessive-determiner': '形容词性物主代词',
    'possessive-pronoun': '名词性物主代词',
    'reflexive-pronoun': '反身代词',
    'one-to-ones': 'one 变 ones',
  },
  'grammar-fill.given.numeral': { 'cardinal-to-ordinal': '基数词变序数词' },
  'grammar-fill.no-hint.preposition': { 'fixed-collocation': '固定搭配', 'contextual-relation': '看前后意思选介词' },
  'grammar-fill.no-hint.article': {
    'the-anaphoric': '前文提到过，用 the',
    'the-shared-context': '双方都知道，用 the',
    'the-postmodified-specific': '后面有修饰限定，用 the',
    'the-structural': '固定说法用 the',
    'indefinite-first-mention': '第一次提到，用 a / an',
    'indefinite-identity-category': '说身份、类别，用 a / an',
    'indefinite-structural': '固定说法用 a / an',
  },
  'grammar-fill.no-hint.pronoun': {
    'referential-it': '指代前文的 it',
    'formal-subject-it': '形式主语 it',
    'formal-object-it': '形式宾语 it',
    'cleft-it': '强调句的 it',
    'substitution-that-those': '替代前文名词的 that / those',
    'impersonal-it': '表天气、时间等的 it',
  },
  'grammar-fill.no-hint.conjunction.coordinating': {
    'addition-sequence': '递进、顺承',
    contrast: '转折',
    choice: '选择',
    restatement: '解释说明',
    'cause-effect': '因果',
    'not-but': 'not … but …',
    'not-just-but-also': 'not just … but also …',
    'not-only-but-also': 'not only … but also …',
    'both-and': 'both … and …',
    'either-or': 'either … or …',
    'neither-nor': 'neither … nor …',
    'whether-or': 'whether … or …',
  },
  'grammar-fill.no-hint.conjunction.relative-clause': {
    'missing-subject': '从句缺主语',
    'missing-object-predicative': '从句缺宾语或表语',
    'missing-possessive': '从句缺所有格（whose）',
    'missing-adverbial': '从句缺状语',
    'preposition-relative': '介词加关系词',
    'as-special': 'as 引导',
  },
  'grammar-fill.no-hint.conjunction.noun-clause': {
    'that-clause': 'that 引导',
    'whether-if': 'whether / if 引导',
    what: 'what 引导',
    who: 'who 一类引导',
    'when-where-why-how': 'when / where / why / how 引导',
    'wh-infinitive': '疑问词加不定式',
  },
  'grammar-fill.no-hint.conjunction.adverbial-clause': {
    time: '时间', reason: '原因', condition: '条件', concession: '让步', purpose: '目的',
    result: '结果', manner: '方式', comparison: '比较', place: '地点',
  },
  'grammar-fill.no-hint.conjunction.cleft': { 'cleft-that': '强调句的 that' },
}

const FACET_LABELS = new Map(GRAMMAR_FACETS.map(facet => [facet.facetKey, facet.label]))

export function grammarFacetLabel(facetKey) {
  return FACET_LABELS.get(facetKey) ?? facetKey ?? ''
}

export function grammarRouteLabel(facetKey, route) {
  if (!route) return ''
  return ROUTES[facetKey]?.[route] ?? route
}

/** 一个考点下面有叫法的全部路线（按表里的顺序），视图里给路线排序用。 */
export function grammarRoutesOf(facetKey) {
  return Object.keys(ROUTES[facetKey] ?? {})
}

/**
 * 分类表里没有「无提示词的副词」，ago 归在介词这一支；它是副词，和答案印在一起时不能叫介词。
 * 只给作答后、印着答案的地方用：题目列表和分组标题照旧用 grammarFacetLabel，印「副词」等于漏答案。
 */
export function isAdverbAnswer(facetKey, answers) {
  return facetKey === 'grammar-fill.no-hint.preposition'
    && [answers].flat().some(answer => /^ago$/iu.test(String(answer ?? '').trim()))
}

/** 印在答案旁边的考点叫法。 */
export function grammarAnswerFacetLabel(facetKey, answers) {
  return isAdverbAnswer(facetKey, answers) ? '副词' : grammarFacetLabel(facetKey)
}

/** 印在答案旁边的路线叫法。 */
export function grammarAnswerRouteLabel(facetKey, route, answers) {
  return isAdverbAnswer(facetKey, answers) && route === 'contextual-relation' ? '看前后意思' : grammarRouteLabel(facetKey, route)
}
