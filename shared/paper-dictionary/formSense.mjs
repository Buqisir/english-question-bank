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

/**
 * 这个词形只能是动词变形：过去式、过去分词、-ing（sprang、sprung、enforcing、springing），不是词头本身。
 * 三单 / 复数同形的 springs 不算（也可能是名词复数）。词条页按它把动词义项排前面，不隐藏别的义项。
 */
export function verbFormOnly(entry, surface) {
  const form = String(surface ?? '').trim().toLowerCase()
  if (!entry?.forms?.length || !form || form === String(entry.headword ?? '').toLowerCase()) return false
  const tags = new Set(entry.forms.filter(item => String(item.form).toLowerCase() === form).flatMap(item => item.tags ?? []))
  return tags.has('past') || tags.has('participle')
}

/** 动词义项排前面，其余保持原顺序。 */
export function verbSensesFirst(senses) {
  return [...senses.filter(isVerbSense), ...senses.filter(sense => !isVerbSense(sense))]
}

export const isVerbSense = sense => /^v/u.test(sense?.pos ?? '')

/** findOccurrence 的结果 { entry, senseId }：词形和义项的词性对不上就丢掉。 */
export function senseFitsForm(match, surface) {
  if (!match || !pastTenseOnly(match.entry, surface)) return match
  const sense = match.entry.senses.find(item => item.senseId === match.senseId)
  return sense && isVerbSense(sense) ? match : null
}
