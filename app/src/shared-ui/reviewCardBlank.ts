/**
 * 填空卡的空：首字母 + 剩下几个字母就几条短横线，长度不能给错；剩下超过 10 个字母改成一条长横线加「共 n 个字母」。
 */
export function clozeBlank(word: string): { first: string; dashes: string; letters: number | null } {
  const chars = Array.from(word)
  const rest = chars.length - 1
  if (rest > 10) return { first: chars[0] ?? '', dashes: '\u2009________', letters: chars.length }
  return { first: chars[0] ?? '', dashes: rest > 0 ? '\u2009' + Array(rest).fill('_').join('\u2009') : '', letters: null }
}
