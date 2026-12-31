// 缩写（BUB-595 收尾）：a.m.、U. S.、D.C.、No. 9、CO₂、LED。封闭的表在 data/abbreviations.json，点其中任何一段都算点了整个缩写。
// 有词条的给 entryId（U.S. → us 的「美国」），没有的给中文和全称，由拆词卡接口显示。出现行只用两类（occurrenceWord，BUB-620）：
//   钟点后面的 am、pm 归 a.m.、p.m.；标 apart 的（IT、WHO）和普通词同形、那个词条又没有这个意思，哪个词条都不归。
//   dotted  逐字母加点，点后可以空一格；lastDot：两头都像选项标号（A.D、B.C），末尾有点才算。
//   exact   大小写要一字不差（LED 不是 led，WHO 不是 who）；前后也是全大写的词时是标题或强调，不算。
//   titled  带点的简称；beforeNumber：后面有数字才算（No. 9）。
//   units   紧跟在数字后面的单位，连数字一起出（2.5 m、30°C、800m²）；tight：中间不能有空格。
//   amounts 钱数后面的数量级（£520m），或者后面是 counted 里的名词（1m litres）。
// 词条和普通词同形的（US 的 us、AD 的 ad）不给词条，只给释义：词条的频次是那个普通词的。
// 词条和释义都写的（km、LED）：先给词条，词典里没有时用释义。
import table from './data/abbreviations.json' with { type: 'json' }

const REACH = 16
const LETTER = '\\p{Script=Latin}'
// 前面紧挨字母、或者「字母.」（A. B. C. 里的 B. C.、J. R. R.）都不是缩写的开头。
const START = `(?<![${LETTER}'’])(?<!(?<!${LETTER})${LETTER}\\.[ \\u00a0]?)`
const dottedPattern = key => {
  const row = table.dotted[key]
  const letters = [...key].map(letter => row.time ? `[${letter}${letter.toUpperCase()}]` : letter)
  // 有空格的写法末尾必须有点：A. I think 不是 A. I.。
  const tight = `${letters.join('\\.')}${row.lastDot ? '\\.' : '\\.?'}`
  const spaced = `${letters.join('\\.[ \\u00a0]')}\\.`
  return { key, kind: 'dotted', pattern: `(?:${tight}|${spaced})(?![${LETTER}\\d])` }
}
const either = keys => keys.sort((a, b) => b.length - a.length).join('|')
// 数字前面紧挨字母的是型号（V2G、T1D）。
const NUMBER = `(?<![${LETTER}\\d.,£$€¥])\\d(?:[\\d,.]*\\d)?`
const UNIT_END = `(?![${LETTER}\\d²³'’]|[-./]${LETTER})`
const unitsOf = tight => either(Object.keys(table.units).filter(key => Boolean(table.units[key].tight) === tight))
// 连数字一起认，点到单位上才算（只选中数字不算）。2h 30m 的 m 是分钟。
const MEASURE = new RegExp(`(?:[£$€¥]\\d(?:[\\d,.]*\\d)?[ \\u00a0]?(?<money>${either(Object.keys(table.amounts))})`
  + `|${NUMBER}[ \\u00a0]?(?<amount>m|bn)(?=[ \\u00a0](?:${either(table.counted)})(?!${LETTER}))[ \\u00a0]${LETTER}+`
  + `|${NUMBER}[ \\u00a0]?(?<duration>h[ \\u00a0]?\\d{1,2}[ \\u00a0]?m(?:in)?)`
  + `|${NUMBER}(?:[ \\u00a0]?(?<unit>${unitsOf(false)})|(?<tight>${unitsOf(true)}))(?<power>(?<=[kcm]?m)[²³])?)${UNIT_END}`, 'gu')
const POWERS = { '²': ['平方', 'square '], '³': ['立方', 'cubic '] }
function measureRow({ groups }) {
  const amount = groups.money ?? groups.amount
  if (amount) return table.amounts[amount]
  if (groups.duration) return { zh: '小时、分钟', full: 'hours, minutes' }
  const row = table.units[groups.unit ?? groups.tight]
  const [zh, full] = POWERS[groups.power] ?? ['', '']
  return zh ? { zh: row.zh.split('；').map(name => `${zh}${name}`).join('；'), full: `${full}${row.full}` } : row
}
const measureUnit = ({ groups, index, 0: text }) => {
  const unit = groups.money ?? groups.amount ?? groups.duration ?? `${groups.unit ?? groups.tight}${groups.power ?? ''}`
  const from = index + text.search(/[^£$€¥\d,.\s]/u)
  return [from, from + unit.length]
}

const RULES = [
  ...Object.keys(table.dotted).sort((a, b) => b.length - a.length).map(dottedPattern),
  // 10 am、9:30AM：钟点后面的 am 不是 be。In 2020 am I 不算。
  { kind: 'time', pattern: `(?<=(?<!\\d)\\d{1,2}(?:[:.]\\d{2})?[ \\u00a0]?)(?:am|AM|pm|PM)(?![${LETTER}\\d'’]|-${LETTER})` },
  { kind: 'titled', pattern: `(?:${Object.keys(table.titled).map(key => key.replace('.', '\\.')).join('|')})(?!${LETTER})` },
  { kind: 'exact', pattern: `(?<![\\d.-])(?:${Object.entries(table.exact).map(([key, row]) => `${key.replace('2', key.length > 2 || key === 'CO2' ? '[2₂]' : '2')}${row.plural ? 's?' : ''}`)
    .sort((a, b) => b.length - a.length).join('|')})(?:['’]s)?(?![${LETTER}\\d₀-₉'’]|-[${LETTER}\\d])` },
].map(rule => ({ ...rule, regex: new RegExp(`${rule.kind === 'time' ? '' : START}${rule.pattern}`, 'gu') }))

const upperNeighbour = (text, start, end) => /[A-Z]{2,}[^a-z\p{Script=Han}]{0,3}$/u.test(text.slice(Math.max(0, start - 8), start))
  || /^[^a-z\p{Script=Han}]{0,3}[A-Z]{2,}/u.test(text.slice(end, end + 8))
const exactKey = surface => {
  const plain = surface.replace(/['’]s$/u, '').replace('₂', '2')
  if (Object.hasOwn(table.exact, plain)) return plain
  const single = plain.replace(/s$/u, '')
  return table.exact[single]?.plural ? single : null
}
const rowOf = surface => {
  const [measure] = surface.matchAll(MEASURE)
  if (measure?.[0] === surface) return measureRow(measure)
  const bare = surface.replace(/[. \u00a0]/gu, '')
  if (/\./u.test(surface) && Object.hasOwn(table.titled, surface)) return table.titled[surface]
  if (/^(?:am|pm)$/iu.test(bare)) return table.dotted[bare.toLowerCase()]
  if (/\./u.test(surface)) return Object.hasOwn(table.dotted, bare) ? table.dotted[bare] : null
  const key = exactKey(surface)
  return key ? table.exact[key] : null
}

/**
 * 选区落在一个缩写里（或正好是它）→ { surface, start, end, entryId?, senseId?, number? }；不是缩写时 null。
 * number：数字加单位、只有释义（2.5 m、£520m），不收进生词本。
 * surface 照卷面原样（U. S.）；entryId 没有时按 surface 问拆词卡接口。
 */
export function abbreviationAt(text, start, end) {
  if (typeof text !== 'string' || !Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 0 || end > text.length || end <= start || end - start > REACH) return null
  let from = start
  let to = end
  while (from < to && /\s/u.test(text[from])) from += 1
  while (to > from && /\s/u.test(text[to - 1])) to -= 1
  if (from === to) return null
  const base = Math.max(0, from - REACH)
  const window = text.slice(base, to + REACH)
  for (const { kind, regex } of RULES) {
    for (const match of window.matchAll(regex)) {
      const at = base + match.index
      const until = at + match[0].length
      if (at > from || until < to) continue
      const row = rowOf(match[0])
      if (!row) continue
      if (kind === 'exact' && upperNeighbour(text, at, until)) continue
      if (row.beforeNumber && !/^[ \u00a0]?\d/u.test(text.slice(until, until + 2))) continue
      return { surface: match[0], start: at, end: until,
        ...(row.entryId ? { entryId: row.entryId } : {}), ...(row.senseId ? { senseId: row.senseId } : {}) }
    }
  }
  for (const match of window.matchAll(MEASURE)) {
    const at = base + match.index
    const until = at + match[0].length
    const [unitStart, unitEnd] = measureUnit(match)
    if (at > from || until < to || until - at > REACH || from >= base + unitEnd || to <= base + unitStart) continue
    const { entryId } = measureRow(match)
    return { surface: match[0], start: at, end: until, ...(entryId ? { entryId } : { number: true }) }
  }
  return null
}

/** 单独一个写法（查词框、拆词卡接口、生词本里存着的词）→ { entryId?, senseId?, zh?, full? }；不在表里时 null。大小写要对；光一个 am、pm 看不出是不是时间，不算。 */
export function abbreviationOf(surface) {
  const text = String(surface ?? '').normalize('NFC').trim()
  const row = text.length <= REACH && !/^(?:am|pm)$/iu.test(text) ? rowOf(text) : null
  if (!row) return null
  const { entryId, senseId, zh, full } = row
  return { ...(entryId ? { entryId } : {}), ...(senseId ? { senseId } : {}), ...(zh ? { zh, full } : {}) }
}

/**
 * 建出现行时，这个词要不要换个写法去找词条（BUB-620）：10 am 的 am → 'a.m.'（折叠后的词条名）；WHO、IT 这类 apart 的 → 原样大写，
 * 找词条时按「哪个词条都不归」处理；别的 → null，照原来的词找。US、AD、STEM 不标 apart：同形的词条里本来就有这个义项，靠判义分开。
 */
const APART = new Set(Object.keys(table.exact).filter(key => table.exact[key].apart))
export function occurrenceWord(text, start, end) {
  const surface = text.slice(start, end)
  const time = /^(?:am|AM|pm|PM)$/u.test(surface)
  if (!time && !APART.has(surface.replace(/['’]s$/u, ''))) return null
  const found = abbreviationAt(text, start, end)
  if (!found || found.start !== start || found.end !== end) return null
  return time ? { word: `${surface[0].toLowerCase()}.m.` } : { word: surface, apart: true }
}
/** 出现行用到的那部分表：进匹配器的指纹，表变了才重配。words 是受影响的词形。只改钟点或 upperNeighbour 的判断时表不变，要升 rule。 */
export const OCCURRENCE_ABBREVIATIONS = { rule: 1, words: ['am', 'pm', ...[...APART].map(key => key.toLowerCase())].sort() }
