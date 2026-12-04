// Display labels shared by the existing paper adapters and offline search.

export const FACET_FRAMEWORKS = {
  'grammar-fill.given.verb.finite': { labelZh: '谓语动词' },
  'grammar-fill.given.verb.non-finite': { labelZh: '非谓语动词' },
  'grammar-fill.given.noun.number': { labelZh: '名词的数' },
  'grammar-fill.given.noun.genitive': { labelZh: '名词的格' },
  'grammar-fill.given.adjective.comparison': { labelZh: '形容词比较等级' },
  'grammar-fill.given.conversion.noun-to-noun': { labelZh: '词形转换（名词→名词）' },
  'grammar-fill.given.conversion.noun-to-adjective': { labelZh: '词形转换（名词→形容词）' },
  'grammar-fill.given.conversion.noun-to-verb': { labelZh: '词形转换（名词→动词）' },
  'grammar-fill.given.conversion.adjective-to-adverb': { labelZh: '词形转换（形容词→副词）' },
  'grammar-fill.given.conversion.adjective-to-noun': { labelZh: '词形转换（形容词→名词）' },
  'grammar-fill.given.conversion.adjective-to-adjective': { labelZh: '词形转换（形容词→形容词）' },
  'grammar-fill.given.conversion.verb-to-adjective': { labelZh: '词形转换（动词→形容词）' },
  'grammar-fill.given.conversion.verb-to-noun': { labelZh: '词形转换（动词→名词）' },
  'grammar-fill.given.conversion.verb-to-adverb': { labelZh: '词形转换（动词→副词）' },
  'grammar-fill.given.pronoun': { labelZh: '代词（给定）' },
  'grammar-fill.given.numeral': { labelZh: '数词' },
  'grammar-fill.no-hint.preposition': { labelZh: '介词' },
  'grammar-fill.no-hint.article': { labelZh: '冠词' },
  'grammar-fill.no-hint.pronoun': { labelZh: '代词（无提示词）' },
  'grammar-fill.no-hint.conjunction.coordinating': { labelZh: '并列连词' },
  'grammar-fill.no-hint.conjunction.relative-clause': { labelZh: '定语从句' },
  'grammar-fill.no-hint.conjunction.noun-clause': { labelZh: '名词性从句' },
  'grammar-fill.no-hint.conjunction.adverbial-clause': { labelZh: '状语从句' },
  'grammar-fill.no-hint.conjunction.cleft': { labelZh: '强调句连接标记' },
}

export const POSITION_LABELS = {
  'seven-choices.position.paragraph-start': '段首',
  'seven-choices.position.paragraph-middle': '段中',
  'seven-choices.position.paragraph-end': '段尾',
}

export const ROLE_LABELS = {
  'seven-choices.role.topic': '主旨句',
  'seven-choices.role.summary': '概括句',
  'seven-choices.role.bridge': '承启句',
  'seven-choices.role.cohesion': '衔接句',
}

export const MECHANISM_LABELS = {
  'seven-choices.cohesion.grammatical.referential-cohesion': '指代衔接',
  'seven-choices.cohesion.grammatical.logical-connector': '逻辑词衔接',
  'seven-choices.cohesion.lexical.topic-field-alignment': '话题场对应',
}

export const SIGNATURE_LABELS = {
  'cloze.signature.verb.action-sequence': '动作顺序',
  'cloze.signature.noun.semantic-field': '前后呼应',
  'cloze.signature.adjective.affective-consistency': '语气照应',
  'cloze.signature.adverb.affective-consistency': '语气照应',
  'cloze.signature.phrase.contextual-composition': '结合语境',
}

export const CLOZE_EVIDENCE_TYPE_LABELS = {
  'collocation-partner': '搭配线索',
  'repetition-echo': '复现呼应',
  'semantic-field': '前后呼应',
  'affective-cue': '语气线索',
  'logical-connector': '逻辑连接',
}

export const READING_SKILL_LABELS = {
  detail: '细节理解',
  inference: '推理判断',
  mainIdea: '主旨大意',
  wordMeaning: '词义猜测',
  authorPurpose: '写作目的',
  attitude: '态度观点',
  title: '标题归纳',
  structure: '篇章结构',
}

export const READING_TRAP_LABELS = {
  sourceLexicalTrap: '原词照搬',
  polarityReversal: '黑白颠倒',
  scopeShift: '范围偷换',
  entityMismatch: '对象错配',
  unsupportedClaim: '无中生有',
}
