// The sample essays of the answer book (BUB-689, 2026-12-24). An answer book may print 【答案】 and the
// essay's first words on one line; the import kept the whole line as the label and six published papers
// lost the first line of an essay. Pure functions, shared by the import and the data checks.

export const E1_RULE_ID = 'E1.essay-text-in-label'
export const E2_RULE_ID = 'E2.essay-split-in-two'
export const E3_RULE_ID = 'E3.declared-essay-missing'
export const E4_RULE_ID = 'E4.official-essay-out-of-date'

const LABEL_WORDS = /^(?:(?:(?:An?|One|The)\s+)?(?:(?:Possible|Sample|Suggested|Reference|Model)\s+)+(?:Versions?|Writings?|Essays?|Answers?|Compositions?)|Versions?|Samples?)(?![A-Za-z])(?:\s*(?:one|two|three|[A-C])(?![A-Za-z'’]))?/iu
const WORD_COUNT = /^words?(?![A-Za-z])/iu
const PARAGRAPH = /^Para(?:graph)?\s*\.?\s*\d+/iu
// A quotation mark, dots or a year right after 【答案】 open the essay, not the label.
const OPENING = /(?:[“"‘’'(（…]|(?<=[】\]］]\s*)\d[\d,]*)\s*$/u
const laterParagraph = /^(?:\s*(?:【[^】]{1,20}】|[［[][^\]］]{1,20}[\]］]))*\s*Para(?:graph)?\s*\.?\s*[2-9]/iu
const cut = text => text.length > 60 ? `${text.slice(0, 60)}…` : text

/** Where essay text starts on a printed label line; -1 when the line is all label. */
export function essayTextStart(line) {
  let at = 0
  for (;;) {
    at += /^[^A-Za-z]*/u.exec(line.slice(at))[0].length
    const known = [LABEL_WORDS, WORD_COUNT, PARAGRAPH].map(rule => rule.exec(line.slice(at))?.[0].length ?? 0).find(Boolean)
    if (!known) break
    at += known
  }
  if (at >= line.length || /^[A-Z](?![A-Za-z'’])\W*$/u.test(line.slice(at))) return -1
  const quoted = OPENING.exec(line.slice(0, at))
  return quoted ? quoted.index : at
}

/** 「Para 2」 and the like, with or without 【答案】 before it. */
export const isLaterParagraphLabel = line => laterParagraph.test(line)

const packed = text => text.replace(/\s+/gu, '')

/** One sealed source-references file. Unofficial essays are ours and never checked. `officialEssays`:
 *  groupId → the essay the materialization stored for the same task, before spelling corrections. */
export function checkSourceEssays(sourceReferences, officialEssays = new Map()) {
  const findings = []
  // A label the author checked against the page says so in its declaration.
  const declared = sourceReferences?.writingRoleDeclarations ?? []
  const allLabel = new Set(declared.filter(entry => entry.labelText === entry.quote).map(entry => entry.quote))
  const ownEssay = new Set(declared.filter(entry => entry.continuesSample === false).map(entry => entry.quote))
  for (const group of sourceReferences?.groups ?? []) {
    // The author found the essay on the page, yet the capture gave up and sealed "not supplied".
    const missing = !group.essays?.entries?.some(entry => entry.provenance !== 'unofficial') && declared.find(entry => entry.role === 'sample-heading' && entry.taskType === group.taskType)
    if (missing) {
      findings.push({ ruleId: E3_RULE_ID, level: 'fail', groupId: group.groupId, referenceId: null, excerpt: cut(missing.quote),
        message: '声明了范文标题，但一篇范文也没收进来' })
    }
    // A declaration written after materialization corrects this file alone; the stored essay keeps the old cut.
    // Only the declared lines are looked for: the stored essay may rightly end before a second sample.
    const official = String(officialEssays.get(group.groupId) ?? '')
    for (const entry of official.trim() ? declared.filter(item => item.taskType === group.taskType) : []) {
      const recut = entry.continuesSample ? entry.quote
        : entry.labelText !== undefined && entry.labelText !== entry.quote ? entry.quote.slice(entry.labelText.length) : null
      if (recut === null || official.split('\n').some(line => packed(line).startsWith(packed(recut)))) continue
      findings.push({ ruleId: E4_RULE_ID, level: 'fail', groupId: group.groupId, referenceId: null, excerpt: cut(entry.quote),
        message: '范文标签改过，整卷数据里的官方范文还是旧的' })
    }
    for (const [index, entry] of (group.essays?.entries ?? []).entries()) {
      if (entry.provenance === 'unofficial') continue
      const label = entry.sourceLabel ?? ''
      const first = (entry.paragraphs ?? []).find(item => item.text?.trim())?.text.trim() ?? ''
      const found = (ruleId, message) => findings.push({ ruleId, level: 'fail', groupId: group.groupId, referenceId: entry.referenceId,
        excerpt: `${cut(label) || '（没有标签）'} ‖ ${cut(first)}`, message })
      if (index && isLaterParagraphLabel(label) && !ownEssay.has(label)) found(E2_RULE_ID, '一篇范文的后一段另存成了一篇')
      else if (essayTextStart(label) >= 0 && !allLabel.has(label)) found(E1_RULE_ID, '范文标签里像有正文，正文会少一行')
      else if (/^[a-z]/u.test(first) && !PARAGRAPH.test(first)) found(E1_RULE_ID, '范文以小写字母开头，前面像少了字')
    }
  }
  return findings
}
