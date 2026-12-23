// 选项类块的显示规则（BUB-594）。类别名 cloze-option，判义那边用同一个名字。
// 完形、七选五、语法选择的选项就是答案：词卡标「本文」，学生会当成答案的意思；有的选项标、有的不标，还会漏答案。
// 所以这类块里的词一律不标「本文」，也不现场判；判过的义项只用来排第一，样子和没判过的一样。
// 阅读、听力的选项是句子或短语，本文义不泄题，不算这一类。讲评能看答案时怎么显示以后另定。
export const CLOZE_OPTION = 'cloze-option'

/** 投影出来的一段文字是不是这类选项：七选五的选项框，或阅读、听力以外题型的选项（sourceProjection 标在 optionClass 上）。 */
export const isClozeOption = stream => stream?.optionClass === CLOZE_OPTION

/** 短语在这类选项里的中文：判过的排第一，仍列两个义项，和没判过的同一个样子。 */
export function optionPhraseGloss(entry, sense) {
  return [sense, ...entry.senses.filter(item => item.senseId !== sense.senseId)].slice(0, 2).map(item => item.glossZh).join('；')
}
