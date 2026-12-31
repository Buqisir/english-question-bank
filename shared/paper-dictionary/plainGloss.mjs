// 不进词典、只给释义的写法：缩写（LED、U. S.、2.5 m）和数字写的序数词、年代（20th、1980s）。拆词卡和生词本共用（BUB-617）。
import { abbreviationOf } from './abbreviations.mjs'
import { numeralSenses } from './numberCompound.mjs'

/** → [{ pos, zh }]；有词条的缩写（a.m.）和别的词都是 null。 */
export function plainSenses(surface) {
  const { zh, full } = abbreviationOf(surface) ?? {}
  if (zh) return [{ pos: '缩写', zh: zh.endsWith('）') ? `${zh.slice(0, -1)}；${full}）` : `${zh}（${full}）` }]
  return numeralSenses(String(surface ?? '').trim())
}
