// A paper's `region` is shown to teachers next to the year and paper name
// (「2025 浙江 …」). Review-published papers carry no region in their import
// provenance, so their sealed importMeta fell back to provenance.source: a
// free-text import note (「Owner 提供…；…source-selection.json」, 「重导批次
// BUB-184」). Those sealed bytes stay as they are; every read that shows a
// region passes it through here, and anything that is not a short place or
// exam name comes back empty.
//
// Real values are short names: 浙江, 全国甲卷, 全国新课标Ⅰ, 新课标 I, 九省联考,
// 深圳, 重庆市巴蜀中学, 浙江金丽衢十二校. Import notes are long and carry clause
// punctuation, paths, file names, batch ids or years.

export const PAPER_REGION_MAX_LENGTH = 12

const PLACEHOLDERS = new Set(['unknown', 'null', 'undefined', '-', '未知'])
// Clause punctuation, path separators and brackets never appear in a place name.
const NOTE_PUNCTUATION = /[；;：:，,。、/\\|（）()【】[\]{}<>《》“”"'‘’=]/u
// Owner / BUB-184 / owner-provided / x.json / sha256 / http / agent notes.
const NOTE_MARKERS = /owner|bub-?\d|\.(?:json|pdf|docx?|png|jpe?g|mp3)\b|sha-?256|https?|agent|import|source|batch/iu
// A year or other multi-digit number means a paper description, not a place.
const MULTI_DIGIT = /\d{2,}/u

// A free-text provenance note (as opposed to a short source label such as
// 「AI 导题」 or 「2024 九省联考 / 高考综合改革适应性测试」): clause
// punctuation, owner / batch markers, file names, digests or links.
const IMPORT_NOTE = /[；;：:]|owner|bub-?\d|\.(?:json|pdf|docx?)\b|sha-?256|https?:/iu
export const IMPORT_NOTE_MAX_LENGTH = 40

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
  if (!region || PLACEHOLDERS.has(region.toLowerCase())) return ''
  if (Array.from(region).length > PAPER_REGION_MAX_LENGTH) return ''
  if (NOTE_PUNCTUATION.test(region) || NOTE_MARKERS.test(region) || MULTI_DIGIT.test(region)) return ''
  return region
}
