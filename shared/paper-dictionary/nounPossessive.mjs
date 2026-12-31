// 名词所有格（author's、students'）去掉词尾后是哪个词。匹配器（otterMatch）、点词对出现行（sideLookup）和短语核对共用一份。
//
// 只看写法，不查词典：调用方先查整个词（o'clock 之类词典里有的写法不受影响），查不到才来问这里，拿到 base 再查一遍。
// it's、that's、who's、let's 这类是缩写，不是所有格：词身在下面这张封闭表里就返回 null，不按长度或词频猜。
// man's 作 man is 讲时也返回 man（仍算 man 出现一次），不区分。
//
// 表 = 判义虚词名单（scripts/paper-dictionary/sense-judge/agent-skip-entries.json）里的全部词 + here、there、let、one 等几个。
// scripts/verify-otter-index.mjs 核对名单里的词都在表里；改这张表会改匹配结果，要升 OTTER_MATCHER_VERSION。
export const NOT_POSSESSIVE = new Set(('the a an i you he she it we they me him her us them my your his its our their mine yours hers ours theirs '
  + 'myself yourself himself herself itself ourselves themselves this that these those some any each every all both either neither none another '
  + 'something anything nothing everything someone anyone everyone nobody somebody anybody everybody no-one noone '
  + 'what which who whom whose when where why how of to in on at for with from by about than and or but nor if because though although unless '
  + 'be not yes here there let one now then so').split(' '))

const POSSESSIVE = /^(.*[\p{L}\p{M}\p{N}])(?:['‘’]s|(?<=s)['‘’])$/iu

/**
 * word：一个词（原样或已折叠，直撇号弯撇号都行）。是名词所有格时返回去掉 's 或 s' 的撇号后的词（写法照原样），否则 null。
 * 返回值是 word 的前缀，所以词尾长度就是 word.length - base.length，定位可以直接减。
 */
export function nounPossessiveBase(word) {
  const base = POSSESSIVE.exec(String(word ?? ''))?.[1] ?? null
  // 只认一个词：so that's、over there's 这种划选的几个词，词尾是缩写，封闭表按整个词身比对拦不住。
  return base === null || /\s/u.test(base) || NOT_POSSESSIVE.has(base.toLowerCase()) ? null : base
}

/**
 * 词尾有几个 code point（author's → 2，students' → 1，不是名词所有格 → 0）。
 * 出现行只盖名词，卷面选区盖整个词：按选区找行时，行的结尾等于选区结尾，或等于选区结尾减去它，都算同一处。
 */
export function nounPossessiveTail(word) {
  const base = nounPossessiveBase(word)
  return base === null ? 0 : [...String(word)].length - [...base].length
}
