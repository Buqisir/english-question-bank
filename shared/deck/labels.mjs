// 课件用到的中文名。和 app/src/features/paper-intelligence/ 里的同名表取值一致（那边是 TS 页面代码，
// shared 不能反向引用）；那边改名时这里跟着改。
export const SKILL_LABELS = Object.freeze({
  detail: '细节理解',
  inference: '推理判断',
  mainIdea: '主旨大意',
  wordMeaning: '词义猜测',
  authorPurpose: '写作目的',
  attitude: '态度观点',
  title: '标题归纳',
  structure: '篇章结构',
})

export const TRAP_LABELS = Object.freeze({
  sourceLexicalTrap: '原词照搬',
  polarityReversal: '黑白颠倒',
  scopeShift: '范围偷换',
  entityMismatch: '对象错配',
  unsupportedClaim: '无中生有',
})

/** 语法填空考点（grammarFillFacetRegistry.ts 的 FACET_FRAMEWORKS）。 */
export const GRAMMAR_POINT_LABELS = Object.freeze({
  'grammar-fill.given.verb.finite': '谓语动词',
  'grammar-fill.given.verb.non-finite': '非谓语动词',
  'grammar-fill.given.noun.number': '名词的数',
  'grammar-fill.given.noun.genitive': '名词的格',
  'grammar-fill.given.adjective.comparison': '形容词比较等级',
  'grammar-fill.given.conversion.noun-to-noun': '词形转换（名词→名词）',
  'grammar-fill.given.conversion.noun-to-adjective': '词形转换（名词→形容词）',
  'grammar-fill.given.conversion.noun-to-verb': '词形转换（名词→动词）',
  'grammar-fill.given.conversion.adjective-to-adverb': '词形转换（形容词→副词）',
  'grammar-fill.given.conversion.adjective-to-noun': '词形转换（形容词→名词）',
  'grammar-fill.given.conversion.adjective-to-adjective': '词形转换（形容词→形容词）',
  'grammar-fill.given.conversion.verb-to-adjective': '词形转换（动词→形容词）',
  'grammar-fill.given.conversion.verb-to-noun': '词形转换（动词→名词）',
  'grammar-fill.given.conversion.verb-to-adverb': '词形转换（动词→副词）',
  'grammar-fill.given.pronoun': '代词（给定）',
  'grammar-fill.given.numeral': '数词',
  'grammar-fill.no-hint.preposition': '介词',
  'grammar-fill.no-hint.article': '冠词',
  'grammar-fill.no-hint.pronoun': '代词（无提示词）',
  'grammar-fill.no-hint.conjunction.coordinating': '并列连词',
  'grammar-fill.no-hint.conjunction.relative-clause': '定语从句',
  'grammar-fill.no-hint.conjunction.noun-clause': '名词性从句',
  'grammar-fill.no-hint.conjunction.adverbial-clause': '状语从句',
  'grammar-fill.no-hint.conjunction.cleft': '强调句连接标记',
})
