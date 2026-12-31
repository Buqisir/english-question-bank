/**
 * 从一段引语中间切出来的单句，常常只剩半边双引号（BUB-572）：
 * “I'm still on the road. ／ you wonder,” Thompson says.
 * 这里只算显示时句首、句尾各要补什么；原文、目标词位置、高亮区间都不动，调用处把补的引号画在原文外面。
 * 整段、整篇的原文不走这里：分段的长引语每段只开不关，本来就是对的写法。
 *
 * 只补看得准的：句里第一个双引号是关的，才在句首补开的；最后一个是开的，才在句尾补关的。
 * 原卷引号方向印反的（says,” To give…）不补，补了更乱，留给导题那边改原文。
 * 单引号和撇号（don’t、’cause、‘word’）一律不看。
 */
const REPORTING = /\b(?:say|says|said|ask|asks|asked|add|adds|added|explain|explains|explained|note|notes|noted|reply|replies|replied|tell|tells|told|recall|recalls|recalled)(?:\s+\p{L}+)?\s*[,:]$/iu

function quoteMarks(text) {
  const marks = []
  for (const match of text.matchAll(/[“”"]/gu)) {
    const at = match.index
    const char = match[0]
    const spaceBefore = at === 0 || /[\s([—–-]/u.test(text[at - 1])
    const spaceAfter = at === text.length - 1 || /[\s,.;:?!)\]—–]/u.test(text[at + 1])
    const open = char === '“' || (char === '"' && (
      spaceBefore !== spaceAfter ? spaceBefore : !marks.at(-1)?.open))
    // 弯引号的方向和两边的空格对不上，就是原卷印反了。
    const reversed = char !== '"' && at > 0 && at < text.length - 1
      && (open ? !spaceBefore && spaceAfter : spaceBefore && !spaceAfter)
    marks.push({ at, char, open, reversed })
  }
  return marks
}

/** @returns {{ before: string, after: string }} 句首、句尾要补的引号，不用补就是空串。 */
export function missingQuotes(text) {
  const none = { before: '', after: '' }
  const marks = typeof text === 'string' ? quoteMarks(text) : []
  if (!marks.length || marks.some(mark => mark.reversed)) return none
  const first = marks[0]
  const last = marks.at(-1)
  // says,” To give…：关引号前是「某某说，」、后面又起一句，这个其实是印反的开引号。
  if (!first.open && REPORTING.test(text.slice(0, first.at)) && /^\s+\p{Lu}/u.test(text.slice(first.at + 1))) return none
  // 16" telescopes：数字后面落单的直引号多半是英寸，不补。
  if (!first.open && first.char === '"' && /\d/u.test(text[first.at - 1] ?? '')) return none
  // 中间的引号要一开一关对得上，才敢说缺的就是两头。
  if (marks.some((mark, index) => index > 0 && mark.open === marks[index - 1].open)) return none
  return {
    before: first.open ? '' : first.char === '"' ? '"' : '“',
    after: last.open ? (last.char === '"' ? '"' : '”') : '',
  }
}

/** 不用标目标词的地方直接拿补好的整句。只用于显示，不能存回去，也不能拿它算位置。 */
export function withMissingQuotes(text) {
  const { before, after } = missingQuotes(text)
  return `${before}${text}${after}`
}
