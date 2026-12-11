// Import-time Chinese keywords and the group gist (Owner 2026-12-07; every family since 2026-12-10:
// the import agent writes 6–8 keywords in the same pass as the Chinese summary).
// Both are optional fields of public-search-metadata-v1 groups; papers sealed before
// this rule carry neither and stay valid.

export const GROUP_KEYWORDS_MIN = 6
export const GROUP_KEYWORDS_MAX = 8
// One character is allowed: 茶、竹、雪 can be a passage's core concept.
const KEYWORD_MIN_CHARS = 1
const KEYWORD_MAX_CHARS = 12
const GIST_MIN_CHARS = 8
const GIST_MAX_CHARS = 120
const cjk = /\p{Script=Han}/u
// List separators and sentence punctuation mean several keywords were packed into one.
const separators = /[，,、；;。.!！?？:：/|\n\t]/u
// Blind ratings (2026-12-07) failed lists for question-type words and empty generic words.
export const GENERIC_KEYWORDS = Object.freeze(new Set([
  '阅读', '阅读理解', '完形', '完形填空', '语法填空', '七选五', '写作', '应用文', '读后续写', '书面表达',
  '细节题', '主旨', '主旨大意', '推理判断', '词义猜测', '文章', '短文', '作者', '读者', '英语',
  '重要', '重要性', '方法', '问题', '生活', '人们', '故事', '经历', '影响', '意义', '变化', '内容',
]))

const chars = (text) => [...text].length

/** Returns issue messages for one group's keywords; empty when valid. */
export function groupKeywordIssues(keywords) {
  if (!Array.isArray(keywords)) return ['keywords 必须是数组']
  const issues = []
  if (keywords.length < GROUP_KEYWORDS_MIN || keywords.length > GROUP_KEYWORDS_MAX) {
    issues.push(`keywords 要 ${GROUP_KEYWORDS_MIN}–${GROUP_KEYWORDS_MAX} 个，现在 ${keywords.length} 个`)
  }
  const seen = new Set()
  for (const keyword of keywords) {
    if (typeof keyword !== 'string') { issues.push('keywords 每项必须是字符串'); continue }
    const normal = keyword.normalize('NFKC')
    if (keyword !== keyword.trim() || /\s{2,}/u.test(keyword)) issues.push(`「${keyword}」首尾或中间有多余空白`)
    if (chars(normal) < KEYWORD_MIN_CHARS || chars(normal) > KEYWORD_MAX_CHARS) issues.push(`「${keyword}」长度应为 ${KEYWORD_MIN_CHARS}–${KEYWORD_MAX_CHARS} 字`)
    if (!cjk.test(normal)) issues.push(`「${keyword}」要用中文`)
    if (separators.test(normal)) issues.push(`「${keyword}」含分隔符或标点，一项只写一个关键词`)
    if (GENERIC_KEYWORDS.has(normal)) issues.push(`「${keyword}」是题型词或泛词`)
    if (seen.has(normal)) issues.push(`「${keyword}」重复`)
    seen.add(normal)
  }
  return issues
}

/** Returns issue messages for a group gist (题组大意); empty when valid. */
export function groupGistIssues(gist) {
  if (typeof gist !== 'string' || !gist.trim()) return ['gist 必须是非空中文句子']
  const issues = []
  if (gist !== gist.trim()) issues.push('gist 首尾有空白')
  if (chars(gist) < GIST_MIN_CHARS || chars(gist) > GIST_MAX_CHARS) issues.push(`gist 长度应为 ${GIST_MIN_CHARS}–${GIST_MAX_CHARS} 字`)
  if (!cjk.test(gist)) issues.push('gist 要用中文')
  return issues
}
