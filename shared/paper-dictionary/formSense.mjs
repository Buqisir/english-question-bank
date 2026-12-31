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

/**
 * 没判出本文义时，选中的词形正好是某个义项的 form（experienced →「有经验的」，BUB-518 的分词形容词义）：
 * 快卡两条都列：这个 form 义项，加同词条第一个动词义（没有动词就用名词）。
 * 谁在前看前一个词：冠词/指示词、所有格、very/more/most… 这类修饰语后面是形容词用法，form 义项在前；
 * 否则（he experienced another surgery、I expected the worst）动词义在前。判过义的地方不走这里。
 */
const ADJ_CUES = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those',
  'my', 'your', 'his', 'her', 'its', 'our', 'their', 'whose',
  'very', 'more', 'most', 'less', 'least', 'highly', 'well', 'so', 'too', 'quite'])
// 系动词（be 动词不算：被动和表语分不开，仍是动词义在前）。
const LINKING = new Set(['become', 'became', 'becomes', 'becoming', 'seem', 'seems', 'seemed', 'seeming',
  'look', 'looks', 'looked', 'looking', 'feel', 'feels', 'felt', 'feeling', 'get', 'gets', 'got', 'gotten', 'getting',
  'remain', 'remains', 'remained', 'remaining', 'stay', 'stays', 'stayed', 'staying', 'grow', 'grows', 'grew', 'grown', 'growing',
  'sound', 'sounds', 'sounded', 'sounding', 'appear', 'appears', 'appeared', 'appearing'])

/** 前一个词是不是形容词用法的信号：上面两份名单，或 Tom's / students' 这样的所有格。 */
export function adjectiveCue(before) {
  const word = String(before ?? '').trim().toLowerCase().replace(/[’]/gu, "'")
  if (!word) return false
  return ADJ_CUES.has(word) || LINKING.has(word) || /^[a-z]+(?:'s|s')$/u.test(word)
}

export function formSenseOf(entry, surface, before) {
  const form = String(surface ?? '').trim().toLowerCase()
  if (!entry?.senses?.length || !form) return null
  const sense = entry.senses.find(item => typeof item.form === 'string' && item.form.toLowerCase() === form)
  if (!sense) return null
  const others = entry.senses.filter(item => item !== sense && !item.folded)
  const other = others.find(isVerbSense) ?? others.find(item => /^n/u.test(item.pos ?? '')) ?? null
  if (!other) return { first: sense, second: null }
  return adjectiveCue(before) ? { first: sense, second: other } : { first: other, second: sense }
}
