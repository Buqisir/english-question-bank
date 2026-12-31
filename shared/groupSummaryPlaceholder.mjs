// 题组大意占位（2026-12-11）：没有讲评概述的题组，发布器曾把题组标题写进
// passages.summary，而导入时题组标题常是位置码（reading.d、listening.long-form、
// cloze），页面上就显示成「大意 reading.d」。位置码不是大意：读出时一律当空值。

// 小写拉丁字母开头、由点或连字符连起来的机器码，且不含中文和空格。
const SLOT_CODE = /^[a-z][a-z0-9]*(?:[.\-_][a-z0-9]+)*$/
// 单个英文词的题型名（cloze、grammar 等）也算占位。
const FAMILY_CODES = new Set(['cloze', 'grammar', 'reading', 'listening', 'writing', 'other', 'seven-choice', 'error-correction'])

export function isGroupSummaryPlaceholder(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return true
  if (FAMILY_CODES.has(text)) return true
  return SLOT_CODE.test(text) && /[.\-_]/.test(text)
}

export function displayGroupSummary(value) {
  return isGroupSummaryPlaceholder(value) ? '' : String(value).trim()
}
