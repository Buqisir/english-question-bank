// A paper's `region` is shown to teachers next to the year and paper name
// (「2025 浙江 …」). Review-published papers carry no region in their import
// provenance, so their sealed importMeta fell back to provenance.source: a
// free-text import note (「Owner 提供…；…source-selection.json」, 「重导批次
// BUB-184」, 「26届雅礼（一）」). Those sealed bytes stay as they are; every
// read that shows a region passes it through here.
//
// The rule detects notes rather than allowing a narrow region shape, so real
// regions with brackets, slashes, 、, digits or long school names survive:
// 新课标I卷(山东), 北京/天津, 江苏南京、盐城, Z20名校联盟, 浙江11校联考,
// 湖北省武汉市华中师大一附中. A value is a note when it has clause
// punctuation, an import marker, a file name / digest / link, an exam date
// (a four-digit year, 「N年」 or 「N届」), or is sentence length.

export const PAPER_REGION_MAX_LENGTH = 24
export const IMPORT_NOTE_MAX_LENGTH = 40

const PLACEHOLDERS = new Set(['unknown', 'null', 'undefined', '-', '未知'])
// Tool labels that name how a paper was imported, not where it is from.
const NON_REGION_LABELS = new Set(['ai 导题', 'ai 导入'])
// Clause punctuation, owner / batch / pipeline markers, file names, digests, links.
const IMPORT_NOTE = /[；;：:。]|owner|bub-?\d|agent|import|source|provenance|\.(?:json|pdf|docx?|png|jpe?g|mp3|txt)\b|sha-?256|https?:|\/users\//iu
// An exam date belongs to a paper description, never to a region.
const EXAM_DATE = /(?:19|20)\d{2}(?!\d)|\d+\s*[年届]/u

/** True when a stored source label is an import note teachers must not see. */
export function isImportNote(value) {
  if (typeof value !== 'string') return false
  const text = value.trim()
  return IMPORT_NOTE.test(text) || Array.from(text).length > IMPORT_NOTE_MAX_LENGTH
}

/** The region to show, or '' when the stored value is not a real region. */
export function displayPaperRegion(value) {
  if (typeof value !== 'string') return ''
  const region = value.replace(/[\s　]+/gu, ' ').trim()
  const key = region.toLowerCase()
  if (!region || PLACEHOLDERS.has(key) || NON_REGION_LABELS.has(key)) return ''
  if (Array.from(region).length > PAPER_REGION_MAX_LENGTH) return ''
  if (IMPORT_NOTE.test(region) || EXAM_DATE.test(region)) return ''
  return region
}

// 找题页卷行和其他列表里的卷名：「年份 地区 卷名」，地区先过 displayPaperRegion。
export function paperSourceLabel({ year, region, paperName } = {}) {
  return [year, displayPaperRegion(region), typeof paperName === 'string' ? paperName.trim() : paperName].filter(Boolean).join(' ')
}

// 题目出处的短卷名：「年份 地区或卷别」（2020 全国丙卷）。模拟卷（realExam 为 false）的地区不是卷别（同地区一模二模分不开），
// 用卷名；卷名去掉开头和年份重复的部分
// （「2025年新课标I卷-答案版」→「2025 新课标I卷」，「26.3广东深圳高三一模英语试卷」→「2026 广东深圳高三一模英语试卷」）。
// 找题页卷行仍用 paperSourceLabel。
export function paperShortLabel({ year, region, paperName, realExam = true } = {}) {
  const place = displayPaperRegion(region)
  if (place && realExam) return [year, place].filter(Boolean).join(' ')
  const name = String(paperName ?? '').trim()
    .replace(/^(?:(?:19|20)\d{2}\s*年?|\d{2}(?:\.\d{1,2}|\s*届|\s*年))\s*/u, '')
    .replace(/[-－—–]\s*(?:答案版|含答案|解析版)$/u, '')
    .trim()
  return [year, name || place].filter(Boolean).join(' ')
}
