// 缩写拆成哪几个词（BUB-595）：don't → do + not，it's → it + is / it + has（一种以上都列，常见的在前）。
// 封闭的写法在 data/contractions.json，名词加 'll、're、've、'd（people're）按词尾拆。不另立缩写词条。
import table from './data/contractions.json' with { type: 'json' }

const SUFFIXES = { "'ll": [['will']], "'re": [['are']], "'ve": [['have']], "'d": [['would'], ['had']] }

/** surface：一个词（弯撇号、大小写都行）→ 读法数组，每种读法是一组词；不是缩写时 null。名词所有格（author's）不在这里。 */
export function contractionReadings(surface) {
  const word = String(surface ?? '').normalize('NFC').trim().toLowerCase().replace(/[‘’]/gu, "'")
  // 点词时词首的撇号当引号去掉了（’em → em），补回来再查一次。
  for (const key of [word, `'${word}`]) if (Object.hasOwn(table.words, key)) return table.words[key]
  const [, base, suffix] = /^([a-z]+(?:-[a-z]+)*)('ll|'re|'ve|'d)$/u.exec(word) ?? []
  return base ? SUFFIXES[suffix].map(rest => [base, ...rest]) : null
}
