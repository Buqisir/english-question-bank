// 词典音标的统一写法（和 Owner 听过的那批单词录音同一套），只改写法、不改读音。
// 升词条的生成器、apply-entry-fixes、超纲词条卡都过这里；entry-lint 用「再过一遍不变」当检查，新词条写成别的样子就红。
//   英音词尾不写 (r)；成音节的 l、n 写出 ə（/ˈeɪbəl/、/ˈneɪʃən/）；同一个词里主重音后面不再标次重音；单音节不标重音；
//   美音 oʊ、ɪr、er、ʊr；非重读的 ɪə、ʊə 写 iə、uə；-ity 写 əti，-ness 写 nəs，-ate/-et 写 ət。
const V = 'iɪeæaɑɒɔoʊuʌɜə'
const NUCLEUS = 'aɪ|aʊ|eɪ|ɔɪ|əʊ|oʊ|ɪə|eə|ʊə'
const ONE = `(?:${NUCLEUS}|[${V}]ː?)`
const UNSTRESSED = `(?<![ˈˌ][^${V}ˈˌ ]*)`
const re = (source, flags = 'gu') => new RegExp(source, flags)
const LONG_I_U = re(`([ˈˌ][^ˈˌ ${V}]*)([iu])(?![ː${V}])`)
// 辅音后面直接跟 l、m、n，再后面又是辅音或词尾：那个 l/m/n 自己成音节，要写出 ə（/ˈsɜːtnti/、/ˈpeɪvmnt/、/ˈfemɪnɪzm/）。
const SYLLABIC = re(`(?<=[^${V}ː ˈˌlr])([lmn])(?=[^${V}jː]|$)`)
// 构词前缀自己带次重音（/ˌriːˈbɪld/、/ˌʌnˈpeɪd/、/ˌɒfˈlaɪn/）；这几个词的开头已经不是拆得开的前缀。
const PREFIX = /^(ʌn|riː|mɪs|nɒn|nɑːn|diː|priː|aʊt|ʌp|daʊn|ɒf|ɔːf|ɒn|ɑːn|mɪd)(?=ˈ)/u
const PREFIX_SPELLING = /^(?:un|re|mis|non|de|pre|out|up|down|off|on|mid)/u
const NOT_PREFIX = new Set(['reactive', 'reactor', 'regain', 'regression', 'reunion', 'decay', 'precaution', 'outstanding', 'upset'])
const vowels = text => (text.match(re(ONE)) ?? []).length

const symbols = text => text.trim().replace(/ {2,}/gu, ' ')
  .replace(/[εɛ]/gu, 'e').replace(/ɹ/gu, 'r').replace(/\^|g/gu, 'ɡ').replace(/\(r\)/gu, '').replace(/əː/gu, 'ɜː').replace(/ɒː/gu, 'ɒ')
  .replace(/ʌɪ/gu, 'aɪ').replace(/a(?![ɪʊi])/gu, 'æ').replace(/ai/gu, 'aɪ').replace(/jj/gu, 'j')
  // 两个元音之间多写的 j（/ɪˈmplɔɪjiː/、/ˈriːjəl/）。
  .replace(/([ɪi]ː?)j(?=[əɪʌæe])/gu, '$1')
  // 词尾的短 ɪ（/ˈfɪtɪŋlɪ/）写 i。
  .replace(/(?<![aeɔ])ɪ(?=$| )/gu, 'i')

/** /…/ 形式的音标 → 统一写法。accent 是 'uk' 或 'us'；word 用来认 -ity、-ness、-ate 这些词尾。 */
export function houseIpa(ipa, accent, word = '') {
  if (!ipa) return ipa
  const spelling = word.toLowerCase()
  let out = symbols(ipa.replace(/^\/|\/$/gu, ''))
  out = accent === 'us' ? out.replace(/əʊ/gu, 'oʊ').replace(/o(?![ʊː])/gu, 'ɔː').replace(/ɒ/gu, 'ɑː') : out.replace(/oʊ/gu, 'əʊ')
  out = out.replace(/ɑ(?!ː)/gu, 'ɑː').replace(/ɔ(?![ːɪ])/gu, 'ɔː').replace(/ɜ(?!ː)/gu, 'ɜː').replace(LONG_I_U, '$1$2ː')
  out = out.split(' ').map(part => { const at = part.indexOf('ˈ') + 1; return at ? part.slice(0, at) + part.slice(at).replace(/ˌ/gu, '') : part }).join(' ')
  // 成音节的 l、n。
  out = out.replace(/([pbtdkɡfvszʃʒθmn])l(?=$| |[dz]$)/gu, '$1əl').replace(/([ptdkbɡfvsz])l(?=mənt|nəs)/gu, '$1əl')
    .replace(re(`([ʃʒ])n(?=$| |[^ˈˌ jr${V}])(?!nəs|əs)`), (match, consonant, at, text) => /^nəs/u.test(text.slice(at + 1)) ? match : `${consonant}ən`)
    .replace(/([tdszvf])n(?=$| |[tsdz](?:$| |[lmrn])|li(?:$| )|nəs|mənt)/gu, '$1ən').replace(/sevn/gu, 'sevən')
    .replace(/((?:ʃ|s|dʒ|z|t|d)ən)l(?=$| )/gu, '$1əl')
  // 非重读的长 iː、ɪə、ʊə、jʊl。
  out = out.replace(/([mt]ʌltɪ|[mt]ʌlt|sent)iː(?=ˈ|$)/gu, '$1i').replace(/lli/gu, 'li').replace(re(`${UNSTRESSED}iːə`), 'iə')
  out = out.replace(SYLLABIC, 'ə$1')
  if (PREFIX_SPELLING.test(spelling) && !NOT_PREFIX.has(spelling)) out = out.replace(PREFIX, 'ˌ$1')
  if (/ically$/u.test(spelling)) out = out.replace(/kəli$/u, 'kli')
  if (/y$/u.test(spelling)) out = out.replace(re(`(ˈ.*[${V}ː][^${V}ː]+)iː$`, 'u'), '$1i')
  if (/it(?:y|ies)$/u.test(spelling) && !/(?:^|[^a-z])(?:city|pity)$/u.test(spelling)) out = out.replace(re(`([ˈˌ][^ˈˌ]*${ONE}[^ˈˌ${V}]*)ɪt(iz?)$`, 'u'), '$1ət$2')
  if (/ness(?:es)?$/u.test(spelling)) out = out.replace(/nɪs(?=$|ɪz)/u, 'nəs')
  if (/[bcdfgklmnprstuv]ate$/u.test(spelling)) out = out.replace(/(?<![eaɔ])ɪt$/u, 'ət')
  // 单音节词本来就没标重音（/bɪəd/），那个 ɪə 是重读的，不动。
  if (/[ˈˌ]/u.test(out)) out = out.replace(re(`${UNSTRESSED}(?<![aɔe])ɪə(?=[^${V}r ˈˌ])`), 'iə').replace(re(`${UNSTRESSED}(?<![aoə])ʊə(?=[^${V}r ˈˌ])`), 'uə')
    .replace(re(`${UNSTRESSED}jʊl(?=[${V}])`), 'jəl')
  if (accent === 'us') out = out.replace(/(?<![aɔe])ɪər/gu, 'ɪr').replace(/eər/gu, 'er').replace(/(?<![ao])ʊər/gu, 'ʊr')
  if (!out.includes(' ') && vowels(out) === 1) out = out.replace(/[ˈˌ]/gu, '')
  return `/${out}/`
}
