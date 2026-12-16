// 词形管义项（BUB-518，Owner 12-16 报：选项 Sprang up 点 Sprang 出「n. 春天」）。
// 只能当过去式用的词形（sprang、took；不同于过去分词 sprung、taken，也不同于原形）后面不可能是名词、形容词义：
// 判义台账给了非动词义就当没判，本文义也只从动词义里挑。过去分词（interested、developed）常作形容词，不在此列。

/** entry.forms 里这个词形只带过去式标签（没有 participle、present），且不是词头本身。 */
export function pastTenseOnly(entry, surface) {
  const form = String(surface ?? '').toLowerCase()
  if (!entry?.forms?.length || form === String(entry.headword ?? '').toLowerCase()) return false
  const tags = new Set(entry.forms.filter(item => String(item.form).toLowerCase() === form).flatMap(item => item.tags ?? []))
  return tags.has('past') && !tags.has('participle') && !tags.has('present')
}

export const isVerbSense = sense => /^v/u.test(sense?.pos ?? '')

/** findOccurrence 的结果 { entry, senseId }：词形和义项的词性对不上就丢掉。 */
export function senseFitsForm(match, surface) {
  if (!match || !pastTenseOnly(match.entry, surface)) return match
  const sense = match.entry.senses.find(item => item.senseId === match.senseId)
  return sense && isVerbSense(sense) ? match : null
}
