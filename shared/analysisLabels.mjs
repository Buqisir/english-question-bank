// 解析数据里的受控代号对应的中文名：讲评栏、课件、伴读 PDF、配相似卡片共用这一份。
// 语法填空的 24 个考点在 grammar-single-blank/labels.mjs。
// 表里没有的代号不显示，verify-similar-v2 会报红；不要把代号漏给老师和学生看。
/** 阅读小题的题型。 */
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

/** 阅读干扰项的错法。 */
export const TRAP_LABELS = Object.freeze({
  sourceLexicalTrap: '原词照搬',
  polarityReversal: '黑白颠倒',
  scopeShift: '范围偷换',
  entityMismatch: '对象错配',
  unsupportedClaim: '无中生有',
})

/** 非谓语的形式。 */
export const NON_FINITE_FORM_LABELS = Object.freeze({
  'to-do': 'to do',
  doing: 'doing',
  done: 'done',
  'to-be-done': 'to be done',
  'being-done': 'being done',
  'having-done': 'having done',
  'to-have-done': 'to have done',
  'having-been-done': 'having been done',
})
