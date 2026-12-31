// 卷面选词：哪些 DOM 容器能对上选区来源的叶子（app 的 mapDomSelection 用），哪些故意不让选。
// 浏览器检查（scripts/lib/selectionCoverage.mjs）用同一份名单核对：PaperSurface 渲染出的每段英文
// 要么在叶子容器里，要么在不让选的名单里；共享组件加新容器或改类名而这里没跟上，检查就红。

/** 普通选项的文字（带 data-paper-option-label 的那一行里）。 */
export const OPTION_TEXT_SELECTOR = '.ps-option-text'
/** 七选五等共用选项库的文字；字母在同一行的 .ps-option-label。 */
export const OPTION_BANK_TEXT_SELECTOR = '.ps-option-bank-text'
export const OPTION_BANK_ITEM_SELECTOR = '.ps-option-bank-item'
export const TABLE_CELL_SELECTOR = '[data-canonical-cell-id]'
export const PARAGRAPH_SELECTOR = '[data-paper-paragraph-id], [data-canonical-block-id]'
export const QUESTION_SELECTOR = '[data-paper-question-id]'

/** 叶子容器的并集（表格整体的 block 不算段落，靠单元格）。 */
export const LEAF_TEXT_SELECTOR = [
  OPTION_TEXT_SELECTOR, OPTION_BANK_TEXT_SELECTOR, TABLE_CELL_SELECTOR,
  '[data-paper-paragraph-id]', '[data-canonical-block-id]:not([data-canonical-block-kind="table"])', QUESTION_SELECTOR,
].join(', ')

/** 选区碰到就不查词、不翻译：输入框、讲评栏、侧栏、顶栏、音频、题号和选项字母、批注。 */
export const SELECTION_FORBIDDEN_SELECTOR = [
  'input', 'textarea', '[contenteditable="true"]', '.paper-browse-lecture', '.paper-browse-rail', '.app-topbar',
  '.paper-browse-audio', '.ps-question-no', '.ps-option-label', '[data-paper-annotation-id]',
].join(',')
